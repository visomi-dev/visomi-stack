import type { Page } from '@playwright/test';

import {
  appPage,
  authClientHeaders,
  expect,
  logout,
  passkeySignup,
  saveRecoveryWords,
  test,
  vaultPage,
  virtualPasskey,
} from '../support/fixtures';
import { reviewNotice, selectPairingPin } from '../support/vault-pairing';
import { confirmPin, localPin, pin, saveVaultNote } from '../support/vault-recovery-setup';

const note = 'Synthetic vault note for a paired device';
const editor = (page: Page) => page.getByLabel('Your note', { exact: true });
const usePasskey = (page: Page) => page.getByRole('button', { name: 'Use a passkey', exact: true });

test(
  'keeps same-RP credentials separate and reads a vault note from a paired device',
  {
    tag: ['@passkeys', '@vault-setup', '@pairing'],
  },
  async ({ page, browser }) => {
    test.slow();
    const { cdp, authenticatorId } = await virtualPasskey(page);
    const credentials = async () => {
      const result = await cdp.send('WebAuthn.getCredentials', { authenticatorId });

      return result.credentials;
    };

    await passkeySignup(page);

    await logout(page);

    await signInWithPasskey(page);

    const [accountKey] = await credentials();

    await page.goto(vaultPage('/en/'));

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();

    await saveRecoveryWords(page);

    await saveVaultNote(page, note);

    const workspace = page.url();
    const keys = await credentials();
    const vaultKey = keys.find((key) => key.credentialId !== accountKey.credentialId)!;

    expect(keys).toHaveLength(2);
    expect(vaultKey.rpId).toBe(accountKey.rpId);
    expect(vaultKey.userHandle).not.toBe(accountKey.userHandle);

    await lock(page);

    await rejectCredential(page, '/api/auth/passkeys/vault/authentication', accountKey.credentialId);

    await usePasskey(page).click();

    await expect(editor(page)).toHaveValue(note);

    await addPin(page);

    await lock(page);

    await localPin(page).fill(pin);

    await expect(editor(page)).toHaveValue(note);

    await lock(page);

    await usePasskey(page).click();

    await expect(editor(page)).toHaveValue(note);

    await page.getByRole('link', { name: 'Link a device', exact: true }).click();

    const peerContext = await browser.newContext({ extraHTTPHeaders: authClientHeaders() });

    try {
      const peer = await peerContext.newPage();
      const peerAuthenticator = await virtualPasskey(peer);
      const currentKeys = await credentials();
      const syncedKey = currentKeys.find((key) => key.credentialId === accountKey.credentialId)!;

      // Mimic a synced account passkey using only credentials from the test authenticator.
      await peerAuthenticator.cdp.send('WebAuthn.addCredential', {
        authenticatorId: peerAuthenticator.authenticatorId,
        credential: syncedKey,
      });

      await peer.goto(appPage('/en/home'));

      await signInWithPasskey(peer);

      await peer.goto(workspace);

      await pairWithPin(page, peer);

      await expect(editor(peer)).toHaveValue(note);
    } finally {
      await peerContext.close();
    }

    await logout(page);

    await rejectCredential(page, '/api/auth/passkeys/authentication', vaultKey.credentialId);

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();
  },
);

async function signInWithPasskey(page: Page) {
  await page.getByRole('button', { name: 'Sign in with a passkey', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}

async function lock(page: Page) {
  await page.getByRole('button', { name: 'Lock vault now', exact: true }).click();

  await expect(page.getByRole('region', { name: 'Unlock your vault', exact: true })).toBeVisible();

  await expect(editor(page)).toHaveCount(0);
}

async function addPin(page: Page) {
  await page.getByRole('link', { name: 'Link a device', exact: true }).click();

  const methods = page.getByRole('region', { name: 'Unlock methods on this device', exact: true });

  await methods.getByText('Add a PIN', { exact: true }).click();

  await localPin(page).fill(pin);

  await confirmPin(page).fill(pin);

  await methods.getByRole('checkbox', { name: 'I understand and want to add a PIN.', exact: true }).check();

  await methods.getByRole('button', { name: 'Confirm and add PIN', exact: true }).click();

  await expect(methods.getByRole('status')).toHaveText('Unlock method added in this browser on this device.');

  await page.getByRole('link', { name: 'Back to vault workspace', exact: true }).click();

  await expect(editor(page)).toHaveValue(note);
}

async function pairWithPin(page: Page, peer: Page) {
  await peer.getByRole('link', { name: 'Link a device', exact: true }).click();

  await selectPairingPin(peer);

  await localPin(peer).fill('208146');

  await confirmPin(peer).fill('208146');

  await peer.getByRole('button', { name: 'Request pairing with PIN', exact: true }).click();

  const code = peer.getByRole('status', { name: /^Pairing code, / });
  const review = peer.getByRole('link', { name: 'Review link for the other device', exact: true });

  await expect(review).toBeVisible();

  const href = await review.getAttribute('href');

  await reviewNotice(page, new URL(href!)).click();

  await expect(code).toHaveText(/^[0-9]{4} [0-9]{4}$/);

  const pairingCode = await code.innerText();

  await page.getByLabel('Pairing code', { exact: true }).fill(pairingCode);

  await page.getByRole('button', { name: 'Approve this device', exact: true }).click();

  await peer.getByRole('link', { name: 'Open vault note', exact: true }).click({ timeout: 45000 });
}

async function rejectCredential(page: Page, endpoint: string, credentialId: string) {
  const origin = new URL(page.url()).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  const { csrfToken } = await session.json();
  const headers = { origin, 'x-csrf-token': csrfToken as string };
  const response = await page.request.post(`${origin}${endpoint}/options`, { headers, data: {} });

  expect(response.ok()).toBe(true);
  const { options, challengeId } = await response.json();
  const request = {
    challenge: [...Buffer.from(options.challenge as string, 'base64url')],
    rpId: options.rpId as string,
    id: [...Buffer.from(credentialId, 'base64')],
  };
  const assertion = await page.evaluate(async ({ challenge, rpId, id }) => {
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: new Uint8Array(challenge),
        rpId,
        allowCredentials: [{ type: 'public-key', id: new Uint8Array(id) }],
        userVerification: 'required',
      },
    });

    return (credential as PublicKeyCredential).toJSON();
  }, request);

  const verification = await page.request.post(`${origin}${endpoint}/verify`, {
    headers,
    data: { challengeId, response: assertion },
  });
  const denial = await verification.json();

  expect(denial).toMatchObject({ error: 'passkey_invalid' });
}
