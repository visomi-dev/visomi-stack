import { readMailCode } from '@visomi-stack/dev-testing';

import {
  authPage,
  expect,
  expireAuthentication,
  password,
  passwordStart,
  saveRecoveryWords,
  signup,
  test,
  vaultPage,
} from './support/fixtures';

test(
  'reauthenticates before deleting a vault and requires confirmation on return',
  { tag: '@backup' },
  async ({ page }) => {
    const email = await signup(page);

    await page.context().clearCookies();

    await passwordStart(page, email);

    const signInCode = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(signInCode);

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    const directory = vaultPage('/en/');

    await page.goto(directory);

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await page.getByRole('button', { name: /^Use a PIN (on this device|instead)$/ }).click();

    await page.getByLabel('Local unlock PIN', { exact: true }).fill('048261');

    await page.getByLabel('Confirm your new PIN', { exact: true }).fill('048261');

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

    await saveRecoveryWords(page);

    await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

    const scopeId = new URL(page.url()).searchParams.get('scopeId');

    expect(scopeId).toBeTruthy();

    await page.goto(directory);

    await expireAuthentication(email, true);

    const row = page.getByRole('listitem').filter({ hasText: scopeId! });
    const start = row.getByRole('button', { name: 'Delete vault', exact: true });
    const confirm = row.getByRole('button', { name: 'Permanently delete this vault', exact: true });
    const waitForDeletion = () =>
      page.waitForResponse(
        (response) => response.request().method() === 'DELETE' && response.url().endsWith(`/${scopeId}`),
      );

    await start.click();

    const [refused] = await Promise.all([waitForDeletion(), confirm.click()]);

    expect(refused.status()).toBe(401);

    await expect(page).toHaveURL(authPage(`/en/reauthenticate?${new URLSearchParams({ returnTo: '/' })}`));

    await page.getByLabel('Current password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Continue', exact: true }).click();

    const verification = page.getByLabel('Verification code', { exact: true });

    await expect(verification).toBeVisible();

    const reauthCode = await readMailCode(email, 'Confirm your identity');

    await verification.fill(reauthCode);

    await page.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page).toHaveURL(directory);

    await expect(start).toBeVisible();

    await expect(confirm).toHaveCount(0);

    await start.click();

    const [deleted] = await Promise.all([waitForDeletion(), confirm.click()]);

    expect(deleted.status()).toBe(200);

    await expect(row).toHaveCount(0);
  },
);
