import type { Page } from '@playwright/test';

import {
  vaultPage,
  authClientHeaders,
  expect,
  passkeySignup,
  saveRecoveryWords,
  signup,
  test,
  virtualPasskey,
} from './support/fixtures';

const pin = '048261';
const sectionTitle = 'Unlock methods on this device';
const localPin = 'Local unlock PIN';
const synced = 'Vault synced';

async function fillPin(page: Page) {
  await page.getByLabel(localPin, { exact: true }).fill(pin);

  await page.getByLabel('Confirm your new PIN', { exact: true }).fill(pin);
}

async function publish(page: Page, note: string) {
  const editor = page.getByLabel('Your note', { exact: true });

  await expect(editor).toBeEditable();

  const [response] = await Promise.all([
    page.waitForResponse((candidate) => candidate.url().endsWith('/sync/push')),
    editor.fill(note),
  ]);

  expect(response.ok()).toBe(true);

  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText(synced);
}

async function lockAndReload(page: Page) {
  await page.getByRole('button', { name: 'Lock vault now', exact: true }).click();

  const locked = page.getByRole('region', { name: 'Unlock your vault', exact: true });

  await expect(locked).toBeVisible();

  await page.reload();

  await expect(locked.getByRole('button', { name: 'Use a passkey', exact: true })).toBeEnabled();

  await expect(locked.getByLabel(localPin, { exact: true })).toBeEditable();
}

async function unlock(page: Page, usePin: boolean) {
  if (usePin) {
    await page.getByLabel(localPin, { exact: true }).fill(pin);
  } else {
    await page.getByRole('button', { name: 'Use a passkey', exact: true }).click();
  }
}

async function setUpVault(page: Page, pinPrimary: boolean) {
  if (pinPrimary) {
    await signup(page);
  } else {
    await passkeySignup(page);
  }

  await page.goto(vaultPage('/en/'));

  await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

  if (pinPrimary) {
    await page.getByRole('button', { name: /^Use a PIN (on this device|instead)$/ }).click();

    await fillPin(page);

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();
  }

  await saveRecoveryWords(page);

  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText(synced);
}

async function addAlternate(page: Page, pinPrimary: boolean) {
  const methods = page.getByRole('region', { name: sectionTitle, exact: true });

  if (pinPrimary) {
    await methods.getByRole('button', { name: 'Add a passkey', exact: true }).click();
  } else {
    await methods.getByText('Add a PIN', { exact: true }).click();

    await expect(methods.getByText(/guess a 6-digit PIN offline/)).toBeVisible();

    await fillPin(page);

    const confirm = methods.getByRole('button', { name: 'Confirm and add PIN', exact: true });

    await expect(confirm).toBeDisabled();

    await methods.getByRole('checkbox', { name: 'I understand and want to add a PIN.', exact: true }).check();

    await confirm.click();
  }
}

async function verifyAlternateRetry(page: Page, pinPrimary: boolean) {
  if (pinPrimary) {
    return;
  }

  await page.getByLabel(localPin, { exact: true }).fill('999999');

  await expect(page.getByRole('status').filter({ hasText: 'That PIN didn’t unlock the vault.' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'Use a passkey', exact: true })).toBeEnabled();
}

for (const primary of ['PIN', 'passkey']) {
  test(
    `adds the alternate to a ${primary} vault and syncs with either method`,
    { tag: ['@unlock-methods', '@sync'] },
    async ({ page, browser, browserName }) => {
      // eslint-disable-next-line playwright/no-skipped-test
      test.skip(browserName !== 'chromium', 'Requires Chromium virtual WebAuthn PRF');
      test.slow();

      await virtualPasskey(page);

      const pinPrimary = primary === 'PIN';

      await setUpVault(page, pinPrimary);

      const workspace = page.url();
      const original = 'Synthetic note before enrollment';
      const alternateEdit = 'Synthetic edit with the alternate';
      const primaryEdit = 'Synthetic edit with the primary';

      await publish(page, original);

      await page.getByRole('link', { name: 'Link a device', exact: true }).click();

      const methods = page.getByRole('region', { name: sectionTitle, exact: true });

      await addAlternate(page, pinPrimary);

      await expect(methods.getByRole('status')).toHaveText('Unlock method added in this browser on this device.');

      await page.getByRole('link', { name: 'Back to vault workspace', exact: true }).click();

      const editor = page.getByLabel('Your note', { exact: true });

      await expect(editor).toHaveValue(original);

      await lockAndReload(page);

      await verifyAlternateRetry(page, pinPrimary);

      await unlock(page, !pinPrimary);

      await expect(editor).toHaveValue(original);

      await publish(page, alternateEdit);

      await page.getByText('Manage recovery words', { exact: true }).click();

      await page.getByRole('button', { name: 'Save new recovery words', exact: true }).click();

      const prompt = `Lock the vault and unlock with your primary ${primary} to continue.`;

      await expect(page.getByRole('status').filter({ hasText: prompt })).toBeVisible();

      await page.getByRole('link', { name: 'Link a device', exact: true }).click();

      await expect(
        page
          .getByRole('status')
          .filter({ hasText: `Lock the vault and unlock with your primary ${primary} to continue.` }),
      ).toBeVisible();

      await page.getByRole('link', { name: 'Back to vault workspace', exact: true }).click();

      await expect(editor).toHaveValue(alternateEdit);

      await lockAndReload(page);

      await unlock(page, pinPrimary);

      await expect(editor).toHaveValue(alternateEdit);

      await publish(page, primaryEdit);

      const storageState = await page.context().storageState();
      const peer = await browser.newContext({ extraHTTPHeaders: authClientHeaders(), storageState });

      try {
        const other = await peer.newPage();

        await other.goto(workspace);

        await other.getByRole('link', { name: 'Link a device', exact: true }).click();

        await expect(other.getByRole('heading', { name: 'Vault devices', exact: true })).toBeVisible();

        await expect(other.getByRole('region', { name: sectionTitle, exact: true })).toHaveCount(0);
      } finally {
        await peer.close();
      }
    },
  );
}

test(
  'offers PIN when a registered vault passkey returns no PRF output on assertion',
  { tag: '@vault-setup' },
  async ({ page, browserName }) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName !== 'chromium', 'Requires Chromium virtual WebAuthn PRF');

    const { cdp } = await virtualPasskey(page);

    await passkeySignup(page);

    await page.goto(vaultPage('/en/'));

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await page.evaluate(() => {
      const get = navigator.credentials.get.bind(navigator.credentials);

      navigator.credentials.get = async (options) => {
        const credential = await get(options);

        if (credential instanceof PublicKeyCredential) {
          credential.getClientExtensionResults = () => ({});
        }

        return credential;
      };
    });

    const assertion = new Promise<void>((resolve) => cdp.once('WebAuthn.credentialAsserted', () => resolve()));
    const registered = page.waitForResponse('**/passkeys/vault/registration/verify');

    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();

    const registration = await registered;

    expect(registration.ok()).toBe(true);

    await assertion;

    await expect(page.getByRole('alert')).toHaveText('This passkey can’t unlock the vault on this device.');

    await expect(page.getByRole('button', { name: 'Use a PIN on this device', exact: true })).toBeEnabled();
  },
);
