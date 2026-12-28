import type { Page } from '@playwright/test';

import { expect, test, vaultUnlockUrl } from './support/fixtures';
import { expectAuthenticatedDocument, observeHydration } from './support/session-reload';
import { note, saveNote, setupPinVault } from './support/vault-reload-setup';

async function hardReload(page: Page, url: string) {
  // Routing bypasses Playwright's HTTP cache on engines without Chromium's Page.reload command.
  await page.route(
    url,
    (route) =>
      route.continue({
        headers: { ...route.request().headers(), 'cache-control': 'no-cache' },
      }),
    { times: 1 },
  );

  await page.reload({ waitUntil: 'domcontentloaded' });
}

test.beforeEach(async ({ context }) => {
  await observeHydration(context);
});

test(
  'a directly opened PIN vault stays in the localized shell after hard reload and opens the same note',
  { tag: ['@vault-unlock', '@shell'] },
  async ({ page }, info) => {
    await setupPinVault(page);

    await saveNote(page);

    const url = page.url().replace('/en/', '/es/');
    const unlockUrl = vaultUnlockUrl(url);
    const locked = page.getByRole('region', { name: 'Abre tu bóveda', exact: true });
    const pin = locked.getByLabel('PIN de desbloqueo local', { exact: true });
    const unlock = locked.getByRole('button', { name: 'Desbloquear con PIN', exact: true });
    const editor = page.getByLabel('Tu nota', { exact: true });

    await page.setViewportSize({ width: 390, height: 844 });

    await expectAuthenticatedDocument(page, info, unlockUrl, note, () => page.goto(unlockUrl));

    await expect(page).toHaveURL(unlockUrl);

    await pin.fill('04826');

    await expect(pin).toHaveValue('04826');

    await expect(editor).toHaveCount(0);

    await pin.pressSequentially('1');

    await expect(editor).toHaveValue(note);

    await expectAuthenticatedDocument(page, info, url, note, () => hardReload(page, url));

    await expect(page).toHaveURL(unlockUrl);

    await expect(editor).toHaveCount(0);

    await expect(locked.getByRole('button', { name: 'Usar passkey', exact: true })).toHaveCount(0);

    await expect(unlock).toHaveCount(0);

    await expect(locked.getByText('Usa tu PIN para ver tus datos.', { exact: true })).toBeVisible();

    await expect(locked.getByText('6 dígitos', { exact: true })).toHaveClass(/\bsr-only\b/);

    await expect(pin).toHaveAccessibleDescription('6 dígitos');

    await expect(pin).toHaveAttribute('maxlength', '6');

    await expect(
      page.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: 'Inicio', exact: true }),
    ).toBeVisible();

    await pin.focus();

    await expect(pin).toBeFocused();

    await pin.evaluate((element) => {
      (element as HTMLInputElement).value = '048261';
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    });

    await expect(editor).toHaveValue(note);

    await expect(page).toHaveURL(url);

    await page.context().setOffline(true);

    try {
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

      await expect(page).toHaveURL(unlockUrl);

      await pin.fill('048261');

      await expect(editor).toHaveValue(note);

      await expect(page).toHaveURL(url);
    } finally {
      await page.context().setOffline(false);
    }
  },
);
