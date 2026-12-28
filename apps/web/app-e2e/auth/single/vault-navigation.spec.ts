import type { Page } from '@playwright/test';

import { appPage, expect, saveRecoveryWords, signup, test } from '../support/fixtures';
import { localPin, pin, saveVaultNote, setUpVaultWithPin } from '../support/vault-recovery-setup';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

test(
  'clears vault access on client navigation and keeps vault activity out of telemetry',
  {
    tag: ['@vault-setup', '@shell', '@telemetry'],
  },
  async ({ page }) => {
    test.slow();
    const telemetry = observeTelemetry(page);

    await page.addInitScript((key) => localStorage.setItem(key, 'accept:0-0-0-1'), browserConsentKey);

    await signup(page);

    await expect.poll(() => telemetry).toContain('/telemetry/activity');

    await page.evaluate(() => document.documentElement.setAttribute('data-test-document', 'account'));

    const navigation = page.getByRole('navigation', { name: 'Primary navigation', exact: true });
    const vault = navigation.getByRole('link', { name: 'Vault example', exact: true });
    const beforeVault = telemetry.length;

    await vault.click();

    await expect(page.locator('html')).toHaveAttribute('data-test-document', 'account');

    await setUpVaultWithPin(page, 'Set up my vault');

    await saveRecoveryWords(page);

    await saveVaultNote(page, 'Synthetic saved note');

    const note = page.getByLabel('Your note', { exact: true });

    await leaveWithDraft(page, false, 'Synthetic unsaved note');

    await expect(note).toHaveValue('Synthetic unsaved note');

    expect(telemetry.slice(beforeVault)).toEqual([]);

    await page.evaluate(() =>
      window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('synthetic vault event') })),
    );

    await leaveWithDraft(page, true, 'Synthetic discarded edit');

    await expect(page).toHaveURL(appPage('/en/home'));

    await expect(page.locator('html')).toHaveAttribute('data-test-document', 'account');

    await expect.poll(() => telemetry.slice(beforeVault)).toContain('/telemetry/activity');

    expect(telemetry.slice(beforeVault)).not.toContain('/telemetry/errors');

    await vault.click();

    await page.getByRole('button', { name: /^Open vault/ }).click();

    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

    await expect(note).toHaveCount(0);

    await localPin(page).fill(pin);

    await expect(note).toHaveValue(/^(Synthetic saved note|Synthetic unsaved note)$/);

    const direct = await page.context().newPage();
    const startupTelemetry = observeTelemetry(direct);

    await direct.goto(page.url());

    await expect(direct.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

    expect(startupTelemetry).toEqual([]);
  },
);

function observeTelemetry(page: Page): string[] {
  const telemetry: string[] = [];

  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;

    if (path.startsWith('/telemetry/')) {
      telemetry.push(path);
    }
  });

  return telemetry;
}

async function leaveWithDraft(page: Page, accept: boolean, draft: string): Promise<void> {
  const dialog = page.waitForEvent('dialog');
  const click = page
    .getByRole('navigation', { name: 'Primary navigation', exact: true })
    .getByRole('link', { name: 'Home', exact: true })
    .evaluate((link, value) => {
      // Dispatch the edit and navigation together so autosave cannot win the race.
      const note = document.querySelector<HTMLTextAreaElement>('#private-note')!;

      note.value = value;
      note.dispatchEvent(new Event('input', { bubbles: true }));
      (link as HTMLElement).click();
    }, draft);
  const prompt = await dialog;
  const message = prompt.message();

  if (accept) {
    await prompt.accept();
  } else {
    await prompt.dismiss();
  }

  await click;

  expect(message).toBe('Leave this page and discard the unsaved vault note?');
}
