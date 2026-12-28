import { expect, test, vaultUnlockUrl } from './support/fixtures';
import { observeHydration } from './support/session-reload';
import { setupPinVault } from './support/vault-reload-setup';

test.beforeEach(async ({ context }) => {
  await observeHydration(context);
});

test(
  'a locked vault links to its device pairing instructions by keyboard',
  { tag: '@vault-unlock' },
  async ({ page }, info) => {
    await setupPinVault(page);

    const url = page.url().replace('/en/', '/es/');
    const target = new URL(url).searchParams;

    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(vaultUnlockUrl(url));

    await expect(page.getByRole('heading', { name: 'Abre tu bóveda', exact: true })).toBeVisible();

    const pairing = page.getByRole('link', { name: 'Vincular otro dispositivo', exact: true });

    await pairing.focus();

    await expect(pairing).toBeFocused();

    await page.screenshot({ path: info.outputPath('vault-pin-es-mobile.png'), animations: 'disabled' });

    await pairing.press('Enter');

    await expect(page.getByRole('heading', { name: 'Vincular un dispositivo', exact: true })).toBeVisible();

    await expect(
      page.getByRole('link', { name: 'Volver al espacio de trabajo de la bóveda', exact: true }),
    ).toBeVisible();

    const security = new URL(page.url());

    for (const field of ['tenantId', 'scopeId', 'objectId']) {
      expect(target.has(field)).toBe(true);
      expect(security.searchParams.get(field)).toBe(target.get(field));
    }

    await expect(
      page.getByText('Desbloquea la nota en este dispositivo para poder aprobar el otro.', { exact: true }),
    ).toBeVisible();
  },
);
