import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  vaultPage,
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

const directory = vaultPage('/en/');
const pin = '048261';
const localPin = (page: Page) => page.getByLabel('Local unlock PIN', { exact: true });
const confirmPin = (page: Page) => page.getByLabel('Confirm your new PIN', { exact: true });

async function chooseRecoveryPin(page: Page) {
  const alternative = page.getByRole('button', { name: 'Use a PIN instead', exact: true });

  await expect(alternative.or(localPin(page))).toBeVisible();

  const visible = await alternative.isVisible();

  if (visible) {
    await alternative.click();
  }
}

async function selectRecover(peer: Page, words: string, peerPin: string) {
  await peer.getByLabel('Recovery words', { exact: true }).fill(words);

  await localPin(peer).fill(peerPin);

  await confirmPin(peer).fill(peerPin);

  await peer.getByRole('button', { name: 'Recover with PIN', exact: true }).click();
}

async function beginVault(page: Page, label: string) {
  await page.goto(directory);

  await page.getByRole('button', { name: label, exact: true }).click();

  await page.getByRole('button', { name: /^Use a PIN (on this device|instead)$/ }).click();

  await localPin(page).fill(pin);

  await confirmPin(page).fill(pin);

  await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

  // PIN derivation and enrollment challenges finish before the recovery key can be saved.
  await page.getByRole('heading', { name: 'Save your 12 words', exact: true }).waitFor({ timeout: 45_000 });

  await expect(page.getByRole('button', { name: 'Confirm vault backup', exact: true })).toBeDisabled();
}

async function makeVault(page: Page, label: string, note: string) {
  await beginVault(page, label);

  const words = await saveRecoveryWords(page);

  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

  const [stored] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/sync/push')),
    page.getByLabel('Your note', { exact: true }).fill(note),
  ]);

  expect(stored.ok()).toBe(true);

  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

  return { url: page.url(), words };
}

test(
  'revokes a PIN device and recovers and pairs across signed generations',
  { tag: ['@recovery', '@pairing'] },
  async ({ page, browser }, info) => {
    test.slow();

    await page.context().setExtraHTTPHeaders(authClientHeaders());

    const email = await signup(page);
    const oldNote = 'Synthetic note from generation one';
    const newNote = 'Synthetic note from generation two';
    const owner = await makeVault(page, 'Set up my vault', oldNote);
    const newNoteUrl = new URL(owner.url);

    newNoteUrl.searchParams.set('objectId', randomUUID());
    const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    const spawnProfile = async () => {
      const context = await browser.newContext({
        baseURL: info.project.use.baseURL,
        extraHTTPHeaders: authClientHeaders(),
      });

      contexts.push(context);
      const peer = await context.newPage();

      await passwordStart(peer, email);

      const emailCode = await readMailCode(email);

      await peer.getByLabel('Verification code', { exact: true }).fill(emailCode);

      await expect(peer.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      return peer;
    };
    const pair = async (peer: Page, peerPin: string) => {
      await peer.goto(owner.url);

      await peer.getByRole('link', { name: 'Link a device', exact: true }).click();

      await chooseRecoveryPin(peer);

      await localPin(peer).fill(peerPin);

      await confirmPin(peer).fill(peerPin);

      await peer.getByRole('button', { name: 'Request pairing with PIN', exact: true }).click();

      const code = peer.getByRole('status', { name: /^Pairing code, / });

      await expect(code).toHaveText(/^[0-9]{4} [0-9]{4}$/);

      const link = peer.getByRole('link', { name: 'Review link for the other device', exact: true });

      await expect(link).toHaveAttribute('href');

      const review = await link.getAttribute('href');

      // Keep the original unlocked profile alive while visiting the review link.
      await page.getByRole('link', { name: 'Link a device', exact: true }).click();

      const url = new URL(review!);

      await page
        .getByRole('link', { name: 'Review request', exact: true })
        .and(page.locator(`[href="${url.pathname}${url.search}"]`))
        .click();

      const pairingCode = await code.innerText();

      await page.getByLabel('Pairing code', { exact: true }).fill(pairingCode);

      await page.getByLabel('Confirm local PIN', { exact: true }).fill(pin);

      await page.getByRole('button', { name: 'Approve this device', exact: true }).click();

      await expect(page.getByRole('status').filter({ hasText: 'Device approved.' })).toBeVisible({ timeout: 45_000 });

      const open = peer.getByRole('link', { name: 'Open vault note', exact: true });

      await expect(open).toBeVisible({ timeout: 45_000 });

      await open.click();

      await expect(peer.getByLabel('Your note', { exact: true })).toHaveValue(oldNote);

      await page.goto(owner.url);

      await localPin(page).fill(pin);

      await expect(page.getByLabel('Your note', { exact: true })).toHaveValue(oldNote);
    };

    try {
      const revoked = await spawnProfile();

      await pair(revoked, '208146');

      const access = page.getByRole('region', { name: 'Vault access', exact: true });
      const members = access.getByRole('listitem');
      const memberLabels = ['This device (this browser)', 'Another device', 'Recovery words'];

      await expect(members).toHaveCount(memberLabels.length);

      for (const [index, label] of memberLabels.entries()) {
        const member = members.nth(index);
        const id = member.getByTitle(/^[\da-f-]{36}$/i);

        await expect(member.getByText(label, { exact: true })).toBeVisible();

        await expect(id).toHaveCSS('white-space', 'nowrap');

        await expect(id).toHaveCSS('text-overflow', 'ellipsis');
      }

      await expect(members.last().getByText('Manage recovery words', { exact: true })).toBeVisible();

      const oldRecoveryId = await members
        .last()
        .getByTitle(/^[\da-f-]{36}$/i)
        .innerText();

      const revoke = page.getByRole('button', { name: 'Revoke device', exact: true });
      const dialog = page.getByRole('dialog', { name: 'Secure this vault', exact: true });

      await revoke.focus();

      await revoke.press('Enter');

      await expect(dialog).toBeVisible();

      await page.keyboard.press('Escape');

      await expect(dialog).toBeHidden();

      await expect(revoke).toBeFocused();

      await revoke.press('Enter');

      await expect(dialog.getByText(oldRecoveryId, { exact: true })).toBeVisible();

      await dialog.getByRole('button', { name: 'Confirm', exact: true }).press('Enter');

      await expect(dialog).toBeHidden();

      await expect(page.getByRole('heading', { name: 'Vault access', exact: true })).toBeFocused();

      await expect(revoke).toHaveCount(0);

      await expect(page.getByRole('status').filter({ hasText: 'Earlier recovery words no longer work' })).toBeVisible();

      // Model time passing between sessions so one per-minute address limit does not span the whole lifecycle.
      await page.context().setExtraHTTPHeaders(authClientHeaders());

      await page.getByLabel('Confirm local PIN', { exact: true }).fill(pin);

      const recoverySetup = access.getByRole('button', { name: 'Set up a vault backup', exact: true });

      await expect(recoverySetup).toBeEnabled();

      // Firefox can deliver pointerup without activating the button.
      await recoverySetup.press('Enter');

      const [approval, newWords] = await Promise.all([
        page.waitForResponse('**/devices/approve'),
        saveRecoveryWords(page),
      ]);

      expect(approval.ok()).toBe(true);
      expect(approval.request().postDataJSON()).toMatchObject({
        recoveryCopy: { format: 'visomi.vault-recovery-copy', version: 1, recipient: { key: { generation: 2 } } },
      });

      await expect(page.getByRole('status').filter({ hasText: 'Your vault backup is ready to use.' })).toBeVisible();

      await page.goto(newNoteUrl.href);

      await localPin(page).fill(pin);

      const note = page.getByLabel('Your note', { exact: true });

      await expect(note).toBeEditable();

      const stored = page.waitForResponse((response) => response.url().endsWith('/sync/push'));

      await note.fill(newNote);

      const result = await stored;

      expect(result.ok()).toBe(true);

      await revoked.goto(newNoteUrl.href);

      await localPin(revoked).fill('208146');

      await expect(
        revoked.getByRole('status').filter({ hasText: 'This device doesn’t have a usable key' }),
      ).toBeVisible();

      await expect(revoked.getByLabel('Your note', { exact: true })).toHaveCount(0);

      const recovered = await spawnProfile();

      await recovered.goto(owner.url);

      await recovered.getByRole('link', { name: 'Link a device', exact: true }).click();

      await startVaultRecovery(recovered);

      await chooseRecoveryPin(recovered);

      await selectRecover(recovered, owner.words, '371054');

      // Argon2id derivation and network round trips can exceed the default timeout on CI.
      await expect(recovered.getByRole('status').filter({ hasText: 'We couldn’t use those words' })).toBeVisible({
        timeout: 30_000,
      });

      await selectRecover(recovered, newWords, '371054');

      await recovered.getByRole('link', { name: 'Open vault note', exact: true }).click({ timeout: 45_000 });

      await expect(recovered.getByLabel('Your note', { exact: true })).toHaveValue(oldNote);

      await recovered.goto(newNoteUrl.href);

      await localPin(recovered).fill('371054');

      await expect(recovered.getByLabel('Your note', { exact: true })).toHaveValue(newNote);

      const newcomer = await spawnProfile();

      await pair(newcomer, '104608');

      await newcomer.goto(newNoteUrl.href);

      await localPin(newcomer).fill('104608');

      await expect(newcomer.getByLabel('Your note', { exact: true })).toHaveValue(newNote);
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  },
);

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
