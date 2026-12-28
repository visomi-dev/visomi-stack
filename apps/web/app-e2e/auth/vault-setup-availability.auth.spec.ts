import { vaultPage, expect, signup, test } from './support/fixtures';

test(
  'opens the Vault navigation item without offering a separate vault when the API is unavailable',
  { tag: '@vault-setup' },
  async ({ page }) => {
    await page.route('**/api/example/{vault,cloud}/policy', (route) => route.fulfill({ status: 404 }));

    await page.goto(vaultPage('/en/'));

    await expect(page).toHaveURL(/\/sign-in/);

    await signup(page);

    const primary = page.locator('app-sidebar').getByRole('navigation', { name: 'Primary navigation' });

    await expect(primary.getByRole('link').last()).toHaveText('Vault example');

    await expect(primary.getByRole('link', { name: 'Cloud example', exact: true })).toHaveCount(0);

    await primary.getByRole('link', { name: 'Vault example', exact: true }).click();

    await expect(page).toHaveURL(vaultPage('/en/'));

    await expect(page.getByRole('heading', { name: 'Vault example', level: 1 })).toBeVisible();

    await expect(
      page.getByRole('status').filter({ hasText: 'The Vault backup service is unavailable right now.' }),
    ).toBeVisible();

    await expect(page.getByRole('button', { name: 'Set up my vault', exact: true })).toHaveCount(0);

    await expect(page.getByRole('heading', { name: 'Local-only sample', exact: true })).toHaveCount(0);

    await expect(page.locator('app-pin-input')).toHaveCount(0);
  },
);

test(
  'shows an unavailable backup state in Spanish without enabling another storage mode',
  { tag: ['@vault-setup', '@backup'] },
  async ({ page }) => {
    await page.route('**/api/example/vault/policy', async (route) => {
      const response = await route.fetch();
      const profile = await response.json();

      delete profile.objectBackups;

      await route.fulfill({ response, json: profile });
    });

    await signup(page);

    await page.goto(vaultPage('/es/'));

    const heading = page.getByRole('heading', { level: 1, name: /bóveda|vault/i });

    await expect(heading).toBeVisible();

    await expect(
      page.getByRole('status').filter({ hasText: 'Por ahora no se pueden guardar respaldos de la bóveda.' }),
    ).toBeVisible();

    await expect(page.getByRole('button', { name: 'Configurar mi bóveda', exact: true })).toHaveCount(0);

    await expect(page.locator('app-pin-input')).toHaveCount(0);
  },
);
