import type { Page } from '@playwright/test';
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
  vaultUnlockUrl,
} from './support/fixtures';
import { directory, pin, localPin, confirmPin, makeVault } from './support/vault-recovery-setup';

async function chooseRecoveryPin(page: Page) {
  const alternative = page.getByRole('button', { name: 'Use a PIN instead', exact: true });

  await expect(alternative.or(localPin(page))).toBeVisible();

  const visible = await alternative.isVisible();

  if (visible) {
    await alternative.click();
  }
}

test(
  'recovers with the original profile gone and deletes only the selected vault',
  { tag: '@recovery' },
  async ({ page, browser }, info) => {
    const email = await signup(page);
    const first = await makeVault(page, 'Set up my vault', 'Synthetic first vault note');
    const other = await makeVault(page, 'Create another vault', 'Synthetic independent note');
    const firstId = new URL(first.url).searchParams.get('scopeId')!;
    const otherId = new URL(other.url).searchParams.get('scopeId')!;

    expect(firstId).not.toBe(otherId);

    // Closing the entire original browser context drops open keys, cookies and local storage.
    await page.context().close();

    const fresh = await browser.newContext({
      baseURL: info.project.use.baseURL,
      extraHTTPHeaders: authClientHeaders(),
    });

    try {
      const peer = await fresh.newPage();

      let sentPrivateMaterial = false;

      peer.on('request', (request) => {
        const body = request.postData();

        if (
          body &&
          (body.includes(first.words) ||
            body.includes(other.words) ||
            /"048261"|Synthetic first vault note|Synthetic independent note/.test(body))
        ) {
          sentPrivateMaterial = true;
        }
      });

      await passwordStart(peer, email);

      const code = await readMailCode(email);

      const [verified] = await Promise.all([
        peer.waitForResponse('**/api/auth/password/verify'),
        peer.getByLabel('Verification code', { exact: true }).fill(code),
      ]);

      expect(verified.status()).toBe(200);

      await expect(peer.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      await peer.goto(first.url);

      await peer.getByRole('link', { name: 'Link a device', exact: true }).click();

      await startVaultRecovery(peer);

      const words = peer.getByLabel('Recovery words', { exact: true });
      const recover = peer.getByRole('button', { name: 'Recover with PIN', exact: true });

      await words.fill(`! ${first.words.split(' ').slice(1).join(' ')}`);

      await chooseRecoveryPin(peer);

      await expect(recover).toBeVisible();

      await localPin(peer).fill(pin);

      await confirmPin(peer).fill(pin);

      await recover.click();

      await expect(
        peer.getByRole('status').filter({ hasText: 'Word 1 isn’t on the recovery word list.' }),
      ).toBeVisible();

      await words.fill(other.words);

      await localPin(peer).fill(pin);

      await confirmPin(peer).fill(pin);

      await recover.click();

      await expect(peer.getByRole('status').filter({ hasText: 'We couldn’t use those words' })).toBeVisible({
        timeout: 30_000,
      });

      await words.fill(first.words);

      // The server commits the approval, but the recipient never gets its reply.
      let approvalInterrupted!: () => void;
      let interruptionFailed!: (error: unknown) => void;
      const interrupted = new Promise<void>((resolve, reject) => {
        approvalInterrupted = resolve;
        interruptionFailed = reject;
      });

      await peer.route(
        `**/scopes/${firstId}/domains/private-resources/devices/approve`,
        async (route) => {
          try {
            const committed = await route.fetch();

            expect(committed.ok()).toBe(true);

            await route.abort('failed');

            approvalInterrupted();
          } catch (error) {
            interruptionFailed(error);
          }
        },
        { times: 1 },
      );

      await localPin(peer).fill(pin);

      await confirmPin(peer).fill(pin);

      await Promise.all([interrupted, recover.click()]);

      await expect(peer.getByRole('status').filter({ hasText: 'Private storage is unavailable' })).toBeVisible({
        timeout: 30_000,
      });

      await words.fill(first.words);

      await localPin(peer).fill('371054');

      await confirmPin(peer).fill('371054');

      await recover.click();

      await expect(
        peer.getByRole('status').filter({ hasText: /couldn’t verify|Private storage is unavailable/ }),
      ).toBeVisible({ timeout: 30_000 });

      await expect(peer.getByRole('link', { name: 'Open vault note', exact: true })).toHaveCount(0, {
        timeout: 30_000,
      });

      await test.step('Resume committed recovery and open the restored note', async () => {
        await words.fill(first.words);

        await localPin(peer).fill(pin);

        await confirmPin(peer).fill(pin);

        await recover.click();

        const open = peer.getByRole('link', { name: 'Open vault note', exact: true });

        await expect(open).toBeVisible({ timeout: 30_000 });

        await open.click({ timeout: 10_000 });

        await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue('Synthetic first vault note');
      });

      await peer.reload();

      await expect(peer).toHaveURL(vaultUnlockUrl(first.url));

      await localPin(peer).fill(pin);

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue('Synthetic first vault note');

      await peer.goto(directory);

      const otherRow = peer.getByRole('listitem').filter({ hasText: otherId });

      await otherRow.getByRole('button', { name: 'Delete vault', exact: true }).click();

      await otherRow.getByRole('button', { name: 'Cancel', exact: true }).click();

      await expect(otherRow.getByRole('button', { name: /Open vault/ })).toBeVisible();

      await otherRow.getByRole('button', { name: 'Delete vault', exact: true }).click();

      const [deleted] = await Promise.all([
        peer.waitForResponse(
          (response) => response.request().method() === 'DELETE' && response.url().endsWith(`/${otherId}`),
        ),
        otherRow.getByRole('button', { name: 'Permanently delete this vault', exact: true }).click(),
      ]);

      expect(deleted.ok()).toBe(true);

      await expect(otherRow).toHaveCount(0);

      await peer
        .getByRole('listitem')
        .filter({ hasText: firstId })
        .getByRole('button', { name: /Open vault/ })
        .click();

      await expect(peer).toHaveURL(vaultUnlockUrl(first.url));

      await localPin(peer).fill(pin);

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue('Synthetic first vault note');

      expect(sentPrivateMaterial).toBe(false);
    } finally {
      await fresh.close();
    }
  },
);

test(
  're-enrolls a vault from its recovery words with a vault-host passkey',
  { tag: '@recovery' },
  async ({ page, browser, browserName }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName !== 'chromium', 'Requires a Chromium virtual PRF authenticator');

    await page.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));

    const email = await signup(page);

    // Start with a signed bootstrap containing only the primary member.
    await page.route(
      '**/devices/bootstrap',
      async (route) => {
        const { primary } = route.request().postDataJSON();
        const response = await route.fetch({ postData: { primary } });

        await route.fulfill({ response });
      },
      { times: 1 },
    );

    const vault = await makeVault(page, 'Set up my vault', 'Synthetic legacy note');

    // The old client did not stage any word enrollment metadata.
    await page.evaluate(() => {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith('vault-recovery-enrollment:')) {
          sessionStorage.removeItem(key);
        }
      }
    });

    await page.reload();

    await expect(page).toHaveURL(vaultUnlockUrl(vault.url));

    await localPin(page).fill(pin);

    await expect(page.getByLabel('Your note', { exact: true })).toHaveValue('Synthetic legacy note');

    await page.getByLabel('Confirm local PIN', { exact: true }).fill(pin);

    await page.getByRole('button', { name: 'Set up a vault backup', exact: true }).click();

    const saved = await saveRecoveryWords(page);

    await expect(page.getByText('Your vault backup is ready to use.', { exact: true })).toBeVisible();

    const updated = 'Synthetic edit after enrolling recovery';
    const [publication] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/sync/push')),
      page.getByLabel('Your note', { exact: true }).fill(updated),
    ]);

    expect(publication.ok()).toBe(true);

    await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

    await page.context().close();

    const fresh = await browser.newContext({
      extraHTTPHeaders: authClientHeaders(),
      baseURL: info.project.use.baseURL,
    });

    try {
      const peer = await fresh.newPage();
      const { credentialIds } = await virtualPasskey(peer);

      await passwordStart(peer, email);

      const code = await readMailCode(email);

      await peer.getByLabel('Verification code', { exact: true }).fill(code);

      await expect(peer.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      const enrolled = await credentialIds();

      await peer.goto(vault.url);

      await peer.getByRole('link', { name: 'Link a device', exact: true }).click();

      await startVaultRecovery(peer);

      await peer.getByLabel('Recovery words', { exact: true }).fill(saved);

      await peer.getByRole('button', { name: 'Recover with a passkey', exact: true }).click();

      await peer.getByRole('link', { name: 'Open vault note', exact: true }).click({ timeout: 45_000 });

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue(updated);

      const after = await credentialIds();

      expect(enrolled).toHaveLength(0);
      expect(after).toHaveLength(1);
      expect(new URL(peer.url()).origin).toBe(new URL(vault.url).origin);
    } finally {
      await fresh.close();
    }
  },
);
