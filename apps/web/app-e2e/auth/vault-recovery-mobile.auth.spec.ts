import type { Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  vaultPage,
  authClientHeaders,
  authPage,
  expireAuthentication,
  expect,
  password,
  passwordStart,
  signup,
  test,
  virtualPasskey,
} from './support/fixtures';

const directory = vaultPage('/en/');
const pin = '048261';
const localPin = (page: Page) => page.getByLabel('Local unlock PIN', { exact: true });
const confirmPin = (page: Page) => page.getByLabel('Confirm your new PIN', { exact: true });

async function clipboardReader(page: Page) {
  const allowed = await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'])
    .then(
      () => true,
      () => false,
    );

  if (allowed) {
    return () => page.evaluate(() => navigator.clipboard.readText());
  }

  let copied = '';

  await page.exposeFunction('captureRecoveryClipboard', (text: string) => {
    copied = text;
  });

  await page.addInitScript(() => {
    const capture = (window as typeof window & { captureRecoveryClipboard: (text: string) => Promise<void> })
      .captureRecoveryClipboard;

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: capture } });
  });

  return () => copied;
}

async function startVault(page: Page, usePasskey: boolean) {
  if (usePasskey) {
    await virtualPasskey(page);
  } else {
    await page.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));
  }

  const email = await signup(page);

  await page.goto(directory);

  await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

  if (usePasskey) {
    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();
  } else {
    await page.getByRole('button', { name: /^Use a PIN (on this device|instead)$/ }).click();

    await localPin(page).fill(pin);

    await confirmPin(page).fill(pin);

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();
  }

  return email;
}

test(
  'copies recovery words on mobile and restores the vault by pasting it in another context',
  { tag: '@recovery' },
  async ({ browser, browserName, page: peer }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName === 'firefox', 'Mobile viewport emulation requires Chromium or WebKit');

    const mobile = await browser.newContext({
      baseURL: info.project.use.baseURL,
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: authClientHeaders(),
    });

    try {
      const page = await mobile.newPage();
      const readClipboard = await clipboardReader(page);
      const email = await startVault(page, browserName === 'chromium');
      const touchOnly = await page.evaluate(() => matchMedia('(pointer: coarse) and (hover: none)').matches);
      const recovery = page.getByRole('region', { name: 'Save your 12 words', exact: true });
      const confirm = recovery.getByRole('button', { name: 'Confirm vault backup', exact: true });

      expect(touchOnly).toBe(true);

      // Vault setup derives the PIN key and generates two RSA-3072 key pairs.
      // Key generation time varies and can exceed the default 5 s timeout on a slow runner.
      await expect(confirm).toBeDisabled({ timeout: 45_000 });

      await expect(recovery.locator('[data-vault-recovery-words][translate="no"] li')).toHaveCount(12);

      await expect(recovery.getByRole('link')).toHaveCount(0);

      const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);

      expect(pageWidth).toBe(390);

      await recovery.getByRole('button', { name: 'Copy words', exact: true }).tap();

      await expect(recovery.getByRole('status')).toHaveText('Words copied.');

      await expect(confirm).toBeDisabled();

      const copied = await readClipboard();

      expect(copied.split(' ')).toHaveLength(12);

      await recovery.getByRole('checkbox', { name: 'I saved all 12 words', exact: true }).check();

      await expect(confirm).toBeEnabled();

      await confirm.tap();

      await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

      const note = 'Synthetic note recovered from the clipboard';
      const stored = page.waitForResponse((response) => response.url().endsWith('/sync/push'));

      await page.getByLabel('Your note', { exact: true }).fill(note);

      const response = await stored;

      expect(response.ok()).toBe(true);

      await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

      const workspace = page.url();

      await mobile.close();

      await peer.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));

      await passwordStart(peer, email);

      const code = await readMailCode(email);

      await peer.getByLabel('Verification code', { exact: true }).fill(code);

      await expect(peer.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      await peer.goto(workspace);

      await peer.getByRole('link', { name: 'Link a device', exact: true }).click();

      await expect(peer).toHaveURL((url) => url.pathname.endsWith('/security'));

      await expireAuthentication(email, true);

      const security = new URL(peer.url());

      security.searchParams.set('recover', 'words');

      await peer.getByRole('button', { name: 'Recover with 12 words', exact: true }).click();

      await expect(peer.getByLabel('Recovery words', { exact: true })).toHaveCount(0);

      await peer.getByRole('button', { name: 'Confirm it’s you', exact: true }).click();

      const returnTo = security.pathname.slice(3) + security.search;

      await expect(peer).toHaveURL(authPage(`/en/reauthenticate?${new URLSearchParams({ returnTo })}`));

      await peer.getByLabel('Current password', { exact: true }).fill(password);

      await peer.getByRole('button', { name: 'Continue', exact: true }).click();

      const verification = peer.getByLabel('Verification code', { exact: true });

      await expect(verification).toBeVisible();

      const reauthCode = await readMailCode(email, 'Confirm your identity');

      await verification.fill(reauthCode);

      await peer.getByRole('button', { name: 'Verify', exact: true }).click();

      await expect(peer).toHaveURL(security.href);

      const words = peer.getByLabel('Recovery words', { exact: true });

      await expect(words).toHaveAttribute('translate', 'no');

      await expect(words).toBeFocused();

      await expect(words).toHaveValue('');

      await words.fill(`  ${copied.toUpperCase().replaceAll(' ', '  ')}  `);

      const recoverWithPin = peer.getByRole('button', { name: 'Recover with PIN', exact: true });

      // Wait for the recovery PIN form to replace the pairing PIN form before entering the PIN.
      await expect(recoverWithPin).toBeVisible();

      await localPin(peer).fill(pin);

      await confirmPin(peer).fill(pin);

      await recoverWithPin.click();

      await peer.getByRole('link', { name: 'Open vault note', exact: true }).click({ timeout: 45_000 });

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue(note);
    } finally {
      await mobile.close();
    }
  },
);
