import { readMailCode } from '@visomi-stack/dev-testing';

import {
  authClientHeaders,
  expect,
  passwordStart,
  saveRecoveryWords,
  startVaultRecovery,
  signup,
  test,
  virtualPasskey,
} from './support/fixtures';
import { beginVault } from './support/vault-recovery-setup';

test(
  'recovers a competing setup using one deliberately created passkey after cancellation',
  { tag: ['@vault-setup', '@recovery'] },
  async ({ page, browser, browserName }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName !== 'chromium', 'Uses the Chromium virtual authenticator credential inventory');
    test.slow();
    const email = await signup(page);

    await beginVault(page, 'Set up my vault');

    const other = await browser.newContext({
      baseURL: info.project.use.baseURL,
      extraHTTPHeaders: authClientHeaders(),
    });

    try {
      const peer = await other.newPage();
      const { credentialIds } = await virtualPasskey(peer);

      await passwordStart(peer, email);

      const code = await readMailCode(email);

      await peer.getByLabel('Verification code', { exact: true }).fill(code);

      await expect(peer.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      await beginVault(peer, 'Continue vault setup');

      expect(peer.url()).toBe(page.url());

      const winner = await saveRecoveryWords(page);

      await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

      const note = 'Synthetic winning setup';

      const [stored] = await Promise.all([
        page.waitForResponse((response) => response.url().endsWith('/sync/push')),
        page.getByLabel('Your note', { exact: true }).fill(note),
      ]);

      expect(stored.ok()).toBe(true);

      await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

      const [loser] = await Promise.all([
        peer.waitForResponse((response) => response.url().endsWith('/devices/bootstrap')),
        saveRecoveryWords(peer),
      ]);

      expect(loser.status()).toBe(409);

      await peer.goto(page.url());

      const security = await peer.getByRole('link', { name: 'Link a device', exact: true }).getAttribute('href');

      await peer.route('**/example/cloud/policy', (route) => route.abort());

      await peer.goto(new URL(security!, peer.url()).href);

      await startVaultRecovery(peer);

      const words = peer.getByLabel('Recovery words', { exact: true });

      await words.fill(winner);

      await peer.getByText('Other passkey options', { exact: true }).click();

      await peer.evaluate(() => {
        const original = navigator.credentials.get.bind(navigator.credentials);

        Object.defineProperty(navigator.credentials, 'get', {
          configurable: true,
          value: async () => {
            Object.defineProperty(navigator.credentials, 'get', { configurable: true, value: original });

            throw new DOMException('Synthetic cancellation', 'NotAllowedError');
          },
        });
      });

      const create = peer.getByRole('button', { name: 'Create a new passkey for this device', exact: true });

      await create.click();

      await peer.getByRole('button', { name: 'Continue with your passkey', exact: true }).click();

      await expect(peer.getByRole('status').filter({ hasText: 'The passkey request didn’t complete.' })).toBeVisible({
        timeout: 30_000,
      });

      const afterCreate = await credentialIds();

      expect(afterCreate).toHaveLength(1);

      await words.fill(winner);

      await peer.getByRole('button', { name: 'Continue with this device’s passkey', exact: true }).click();

      await peer.getByRole('button', { name: 'Finish linking with a passkey', exact: true }).click();

      await peer.getByRole('link', { name: 'Open vault note', exact: true }).click({ timeout: 45_000 });

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue(note);

      const afterRetry = await credentialIds();

      expect(afterRetry).toEqual(afterCreate);
    } finally {
      await other.close();
    }
  },
);
