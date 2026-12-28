import { randomUUID } from 'node:crypto';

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
} from './support/fixtures';
import { expectFocusedWithDiagnostics } from './support/focus-diagnostics';
import { pin, localPin, confirmPin, makeVault } from './support/vault-recovery-setup';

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

      await expectFocusedWithDiagnostics(page.getByRole('heading', { name: 'Vault access', exact: true }));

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
