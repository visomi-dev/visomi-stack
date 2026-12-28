import type { Page } from '@playwright/test';

import { appPage, expect, saveRecoveryWords, signup, test } from '../support/fixtures';
import { localPin, pin, saveVaultNote, setUpVaultWithPin } from '../support/vault-recovery-setup';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

const vaultPath = /^\/app\/en\/vault(?:\/|$)/;

test(
  'clears vault access on client navigation and keeps vault activity out of telemetry',
  {
    tag: ['@vault-setup', '@shell', '@telemetry'],
  },
  async ({ page }) => {
    test.slow();
    const readTelemetry = await observePageTelemetry(page);

    await page.addInitScript((key) => localStorage.setItem(key, 'accept:0-0-0-1'), browserConsentKey);

    await signup(page);

    await expect.poll(readTelemetry).toContainEqual(expect.objectContaining({ path: '/telemetry/activity' }));

    await page.evaluate(() => document.documentElement.setAttribute('data-test-document', 'account'));

    const navigation = page.getByRole('navigation', { name: 'Primary navigation', exact: true });
    const vault = navigation.getByRole('link', { name: 'Vault example', exact: true });

    await vault.click();

    await expect(page).toHaveURL((url) => vaultPath.test(url.pathname));

    const atVaultEntry = await readTelemetry();

    await expect(page.locator('html')).toHaveAttribute('data-test-document', 'account');

    await setUpVaultWithPin(page, 'Set up my vault');

    await saveRecoveryWords(page);

    await saveVaultNote(page, 'Synthetic saved note');

    const note = page.getByLabel('Your note', { exact: true });

    await leaveWithDraft(page, false, 'Synthetic unsaved note');

    await expect(note).toHaveValue('Synthetic unsaved note');

    await expect(page).toHaveURL((url) => vaultPath.test(url.pathname));

    const afterDeclinedExit = await readTelemetry();

    expect(afterDeclinedExit.slice(atVaultEntry.length)).toEqual([]);

    await page.evaluate(() =>
      window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('synthetic vault event') })),
    );

    await leaveWithDraft(page, true, 'Synthetic discarded edit');

    const home = appPage('/en/home');

    await expect(page).toHaveURL(home);

    await expect(page.locator('html')).toHaveAttribute('data-test-document', 'account');

    await expect
      .poll(async () => {
        const requests = await readTelemetry();

        return requests.slice(atVaultEntry.length);
      })
      .toContainEqual({ path: '/telemetry/activity', pagePath: new URL(home).pathname });

    await vault.click();

    await page.getByRole('button', { name: /^Open vault/ }).click();

    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

    await expect(note).toHaveCount(0);

    await localPin(page).fill(pin);

    await expect(note).toHaveValue(/^(Synthetic saved note|Synthetic unsaved note)$/);

    await expect(page.locator('html')).toHaveAttribute('data-test-document', 'account');

    const direct = await page.context().newPage();
    const startupTelemetry = observeTelemetry(direct);

    await direct.goto(page.url());

    await expect(direct.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

    expect(startupTelemetry).toEqual([]);
    const requests = await readTelemetry();

    expect(requests.filter(({ pagePath }) => vaultPath.test(pagePath))).toEqual([]);
    expect(requests.slice(atVaultEntry.length).map(({ path }) => path)).not.toContain('/telemetry/errors');
  },
);

type TelemetryWindow = typeof window & { telemetryRequests: { path: string; pagePath: string }[] };

async function observePageTelemetry(page: Page) {
  await page.addInitScript(() => {
    const browser = window as TelemetryWindow;
    const requests: TelemetryWindow['telemetryRequests'] = [];
    const originalFetch = window.fetch.bind(window);
    const originalSendBeacon = navigator.sendBeacon.bind(navigator);

    browser.telemetryRequests = requests;

    function record(target: string | URL) {
      const { pathname } = new URL(target, document.baseURI);

      if (pathname.startsWith('/telemetry/')) {
        requests.push({ path: pathname, pagePath: window.location.pathname });
      }
    }

    window.fetch = (input, init) => {
      record(input instanceof Request ? input.url : input);

      return originalFetch(input, init);
    };
    navigator.sendBeacon = (target, data) => {
      record(target);

      return originalSendBeacon(target, data);
    };
  });

  return () => page.evaluate(() => (window as TelemetryWindow).telemetryRequests);
}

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
