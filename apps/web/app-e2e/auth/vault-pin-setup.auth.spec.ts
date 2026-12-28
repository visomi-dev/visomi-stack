import { readMailCode } from '@visomi-stack/dev-testing';

import {
  vaultPage,
  appPage,
  openAccount,
  authClientHeaders,
  saveRecoveryWords,
  expect,
  logout,
  password,
  signup,
  test,
  vaultUnlockUrl,
} from './support/fixtures';
import { expectCenteredCard } from './support/vault-card-layout';

test(
  'sets up one synchronized Vault with an explicitly chosen PIN and reopens its note',
  { tag: ['@vault-setup', '@vault-unlock', '@sync'] },
  async ({ page }, info) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));

    test.slow();
    const email = await signup(page);

    await page.goto(vaultPage('/en/'));

    const setup = page.getByRole('button', { name: 'Set up my vault', exact: true });
    const pinOption = page.getByRole('button', { name: 'Use a PIN on this device', exact: true });
    const pin = page.getByLabel('Local unlock PIN', { exact: true });
    const confirmation = page.getByLabel('Confirm your new PIN', { exact: true });
    const unlock = page.getByRole('button', { name: 'Unlock with PIN', exact: true });
    const note = 'SYNTHETIC_NOTE_IN_THE_SYNCED_VAULT';

    await expect(setup).toHaveCount(1);

    await expect(page.getByRole('heading', { name: 'Local-only sample', exact: true })).toHaveCount(0);

    await expect(page.locator('app-pin-input')).toHaveCount(0);

    await setup.click();

    await expect(pinOption).toBeVisible();

    await expect(page.getByText('Passkey unlock is unavailable here.', { exact: true })).toBeVisible();

    await expect(page.locator('#vault-pin-warning')).toBeVisible();

    await expect(page.locator('app-pin-input')).toHaveCount(0);

    await pinOption.click();

    await expect(pin).toBeFocused();

    await expect(page.getByRole('heading', { name: 'Set up a PIN', exact: true })).toBeVisible();

    await expect(page.getByText('Passkey unlock is unavailable here.', { exact: true })).toBeVisible();

    await expect(page.getByRole('button', { name: 'Use a passkey instead', exact: true })).toHaveCount(0);

    await pin.fill('048261');

    await confirmation.fill('048261');

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

    await saveRecoveryWords(page);

    const [publication] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/sync/push')),
      page.getByLabel('Your note', { exact: true }).fill(note),
    ]);

    expect(publication.ok()).toBe(true);

    await expect(page.getByRole('button', { name: /save encrypted|upload encrypted/i })).toHaveCount(0);

    await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

    const workspace = page.url();

    await page.setViewportSize({ width: 390, height: 844 });

    await page.reload();

    await expect(page).toHaveURL(vaultUnlockUrl(workspace));

    const locked = page.getByRole('region', { name: 'Unlock your vault', exact: true });

    await expectCenteredCard(locked);

    const account = await openAccount(page);

    await expect(account.getByRole('link', { name: 'Security', exact: true })).toHaveAttribute(
      'href',
      appPage('/en/security'),
    );

    await page.getByRole('button', { name: 'Close navigation', exact: true }).click();

    await expect(page.getByText('You’re signed in. Unlock this vault to open your note.')).toHaveCount(0);

    await expect(locked.getByRole('button', { name: 'Use a passkey', exact: true })).toHaveCount(0);

    await expect(unlock).toHaveCount(0);

    await expect(locked.getByText('Use your PIN to view your data.', { exact: true })).toBeVisible();

    const pinWidget = locked.locator('app-pin-input');
    const pinWidth = await pinWidget.boundingBox();
    const fieldWidth = await locked.locator('app-field').boundingBox();

    expect(pinWidth?.width).toBeCloseTo(fieldWidth!.width);

    await expect(pinWidget.locator('.slot')).toHaveCount(6);

    await pin.focus();

    await expect(pin).toBeFocused();

    await page.screenshot({ path: info.outputPath('vault-pin-locked-mobile.png'), animations: 'disabled' });

    await expect(confirmation).toHaveCount(0);

    await expect(page.getByText(note, { exact: true })).toHaveCount(0);

    await pin.fill('048260');

    await expect(page.getByRole('status').filter({ hasText: /PIN|encrypted data/i })).toBeVisible();

    await expect(page.getByText(note, { exact: true })).toHaveCount(0);

    await expect(pin).toHaveValue('');

    await expect(pin).toBeFocused();

    await pin.fill('048261');

    await expect(page.getByLabel('Your note', { exact: true })).toHaveValue(note);

    await page.setViewportSize({ width: 1280, height: 900 });

    const primary = page.locator('app-sidebar').getByRole('navigation', { name: 'Primary navigation' });

    await page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true }).click();

    await expect(page).toHaveURL(appPage('/en/home'));

    await primary.getByRole('link', { name: 'Vault example', exact: true }).click();

    await expect(page).toHaveURL(vaultPage('/en/'));

    await page.getByRole('button', { name: /Open vault/ }).click();

    await expect(page).toHaveURL(vaultUnlockUrl(workspace));

    await pin.fill('048261');

    await expect(page.getByLabel('Your note', { exact: true })).toHaveValue(note);

    await expect(setup).toHaveCount(0);

    // The next sign-in represents a new visit by this synthetic user.
    await page.context().setExtraHTTPHeaders(authClientHeaders());

    await logout(page);

    await page.goto(workspace);

    await page.getByRole('link', { name: 'Use a password', exact: true }).click();

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();

    const code = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page).toHaveURL(vaultUnlockUrl(workspace));

    await expect(pin).toBeVisible();

    await page.goto('/en/db-example/cloud');

    await expect(page.getByRole('button', { name: 'Create a test workspace' })).toBeVisible();

    await expect(page.getByLabel('Local unlock PIN', { exact: true })).toHaveCount(0);
  },
);
