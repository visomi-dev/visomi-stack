import type { Page } from '@playwright/test';

import {
  vaultPage,
  authClientHeaders,
  saveRecoveryWords,
  expect,
  passkeySignup,
  test,
  vaultUnlockUrl,
  virtualPasskey,
} from './support/fixtures';
import { expectCenteredCard } from './support/vault-card-layout';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

test.describe('Vault passkey setup in Chromium', { tag: '@vault-setup' }, () => {
  // eslint-disable-next-line playwright/no-skipped-test
  test.skip(({ browserName }) => browserName !== 'chromium', 'Requires a Chromium virtual authenticator');

  test('resumes the same setup after cancellation and a bootstrap failure, then lists the empty vault', async ({
    page,
  }) => {
    test.slow();
    const { credentialIds } = await virtualPasskey(page);

    await passkeySignup(page);

    const signInKeys = await credentialIds();
    const directory = vaultPage('/en/');
    const resume = page.getByRole('button', { name: 'Continue vault setup', exact: true });
    const open = page.getByRole('button', { name: /^Open vault/ });
    const passkey = page.getByRole('button', { name: 'Set up with a passkey', exact: true });
    const note = page.getByLabel('Your note', { exact: true });

    await page.goto(directory);

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await expect(passkey).toBeVisible();

    const workspace = page.url();

    await page.evaluate(() => {
      Object.defineProperty(navigator.credentials, 'get', {
        value: async () => {
          throw new DOMException('Synthetic user cancellation', 'NotAllowedError');
        },
      });
    });

    await passkey.click();

    await expect(page.getByRole('alert')).toContainText('The passkey request didn’t complete.');

    await page.goto(directory);

    await expect(resume).toBeVisible();

    await expect(open).toHaveCount(0);

    // Keep the deliberately repeated setup visits within the gateway's per-address budget.
    await page.context().setExtraHTTPHeaders(authClientHeaders());

    await resume.click();

    await expect(page).toHaveURL(workspace);

    await page.route(
      '**/devices/bootstrap',
      (route) => route.fulfill({ status: 503, json: { error: 'persistence_unavailable' } }),
      { times: 1 },
    );

    await passkey.click();

    await saveRecoveryWords(page);

    await expect(page.getByText('Private storage is unavailable on this device.', { exact: false })).toBeVisible();

    await expect(note).toHaveCount(0);

    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toHaveCount(0);

    await page.reload();

    await expect(passkey).toBeEnabled();

    await page.goto(directory);

    await expect(resume).toBeVisible();

    await expect(open).toHaveCount(0);

    await resume.click();

    await expect(page).toHaveURL(workspace);

    await page.route(
      '**/devices/bootstrap',
      async (route) => {
        const committed = await route.fetch();

        expect(committed.ok()).toBe(true);

        await route.abort('failed');
      },
      { times: 1 },
    );

    await passkey.click();

    await saveRecoveryWords(page);

    await expect(
      page.getByRole('status').filter({ hasText: 'Keep all the words you’ve saved and set up a new backup.' }),
    ).toBeVisible();

    await expect(note).toBeEditable();

    const afterSetup = await credentialIds();

    expect(afterSetup).toHaveLength(signInKeys.length + 1);

    await page.context().setExtraHTTPHeaders(authClientHeaders());

    await page.goto(directory);

    await expect(page.getByRole('heading', { name: 'Your vaults', exact: true })).toBeVisible();

    await expect(open).toHaveCount(1);

    await expect(resume).toHaveCount(0);

    await open.click();

    await expect(page).toHaveURL(vaultUnlockUrl(workspace));

    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

    const [firstPull] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/sync/pull')),
      page.getByRole('button', { name: 'Use a passkey', exact: true }).click(),
    ]);

    expect(firstPull.status()).toBe(200);

    await expect(note).toBeEditable();

    await expect(note).toHaveValue('');
  });

  test('offers PIN after a vault registration on an authenticator without PRF', async ({ page }, info) => {
    const { credentialIds } = await virtualPasskey(page, false);

    await passkeySignup(page);

    await page.goto(vaultPage('/en/'));

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();

    const pinOption = page.getByRole('button', { name: 'Use a PIN on this device', exact: true });
    const step = page.getByRole('region', { name: 'Choose an unlock method', exact: true });

    await expect(pinOption).toBeVisible();

    await expect(step.getByRole('alert')).toHaveText('This passkey can’t unlock the vault on this device.');

    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 375, height: 812 },
    ]) {
      await page.setViewportSize(viewport);

      await page.screenshot({
        path: info.outputPath(`vault-setup-fallback-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled',
      });
    }

    const endpoint = new URL('/api/auth/passkeys/vault-credentials', page.url());
    const response = await page.request.get(endpoint.href);
    const inventory: unknown = await response.json();

    expect(inventory).toEqual({ credentialIds: [] });
    const beforePin = await credentialIds();

    await pinOption.click();

    await page.getByLabel('Local unlock PIN', { exact: true }).fill('048261');

    await page.getByLabel('Confirm your new PIN', { exact: true }).fill('048261');

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

    await saveRecoveryWords(page);

    await expect(page.getByLabel('Your note', { exact: true })).toBeEditable();

    await expect(credentialIds()).resolves.toEqual(beforePin);
  });

  test('sets up the synchronized Vault with verified PRF and no PIN', async ({ page, browser }, info) => {
    const { cdp, credentialIds } = await virtualPasskey(page);
    const assertions: string[] = [];
    let prfSent = false;

    cdp.on('WebAuthn.credentialAsserted', ({ credential }) => assertions.push(credential.credentialId));
    page.on('request', (request) => {
      prfSent ||= /"prf"\s*:/.test(request.postData() ?? '');
    });

    await passkeySignup(page);

    const vaultOrigin = vaultPage('/');
    let telemetryRequests = 0;

    await page.addInitScript(
      ({ origin, key }) => {
        if (location.origin === origin) {
          localStorage.setItem(key, 'accept:0-0-0-1');
        }
      },
      { key: browserConsentKey, origin: new URL(vaultOrigin).origin },
    );

    page.on('request', (request) => {
      if (/(?:^|\/)telemetry(?:\/|$)/.test(new URL(request.url()).pathname)) {
        telemetryRequests++;
      }
    });

    const registered = await credentialIds();

    expect(registered).toHaveLength(1);

    await page.goto(vaultPage('/en/'));

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    const method = page.getByRole('region', { name: 'Choose an unlock method', exact: true });
    const pinSetup = page.getByRole('region', { name: 'Set up a PIN', exact: true });
    const passkey = page.getByRole('button', { name: 'Set up with a passkey', exact: true });
    const choosePin = method.getByRole('button', { name: 'Use a PIN instead', exact: true });
    const choosePasskey = pinSetup.getByRole('button', { name: 'Use a passkey instead', exact: true });
    const pin = page.getByLabel('Local unlock PIN', { exact: true });
    const warning = page.locator('#vault-pin-warning');

    await expect(method.getByText('Step 1 of 3', { exact: true })).toBeVisible();

    await expect(warning).toHaveCount(0);

    await choosePin.click();

    await expect(pin).toBeFocused();

    await expect(warning).toHaveText(
      'Anyone with a copy of your encrypted data can try every PIN offline, so a PIN offers less protection than a passkey.',
    );

    await expect(pinSetup.getByText('Setup requires a connection.', { exact: false })).toBeVisible();

    await expect(passkey).toHaveCount(0);

    await choosePasskey.press('Enter');

    await expect(passkey).toBeFocused();

    await expect(warning).toHaveCount(0);

    await expect(pin).toHaveCount(0);

    await passkey.click();

    await expect(page.getByText('Step 2 of 3', { exact: true })).toBeVisible();

    await saveRecoveryWords(page);

    await expect(page.getByLabel('Your note', { exact: true })).toBeVisible();

    await expect(page.getByLabel('Your note', { exact: true })).toBeEditable();

    const afterSetup = await credentialIds();
    const unlockId = afterSetup.find((id) => !registered.includes(id))!;

    expect(afterSetup).toHaveLength(2);
    expect(assertions).toEqual([unlockId]);

    const vault = new URL(page.url()).origin;
    const list = await page.request.get(`${vault}/api/auth/passkeys/vault-credentials`);
    const ids: unknown = await list.json();

    expect(list.headers()['cache-control']).toBe('no-store');
    expect(ids).toEqual({ credentialIds: [Buffer.from(unlockId, 'base64').toString('base64url')] });

    await expectWrongPurpose(page, vault, '/passkeys/vault/authentication', registered[0]);

    const context = await browser.newContext({ extraHTTPHeaders: authClientHeaders() });

    try {
      const signedOut = await context.newPage();
      const auth = new URL(vault);

      auth.hostname = auth.hostname.replace(/^vault\./, 'auth.');

      await expectWrongPurpose(signedOut, auth.origin, '/passkeys/authentication', unlockId);
    } finally {
      await context.close();
    }

    await expect(page.locator('app-pin-input')).toHaveCount(0);

    const workspace = page.url();

    await page.reload();

    await expect(page).toHaveURL(vaultUnlockUrl(workspace));

    const locked = page.getByRole('region', { name: 'Unlock your vault', exact: true });
    const usePasskey = locked.getByRole('button', { name: 'Use a passkey', exact: true });

    await expectCenteredCard(locked);

    await expect(page.getByRole('navigation').getByRole('link', { name: 'Home', exact: true })).toBeVisible();

    await expect(locked.getByLabel('Local unlock PIN', { exact: true })).toHaveCount(0);

    await expect(usePasskey).toBeEnabled();

    expect(assertions).toEqual([unlockId]);

    await usePasskey.focus();

    await expect(usePasskey).toBeFocused();

    await page.screenshot({ path: info.outputPath('vault-passkey-locked-desktop.png'), animations: 'disabled' });

    await usePasskey.press('Enter');

    await expect(page.getByLabel('Your note', { exact: true })).toBeEditable();

    expect(assertions).toEqual([unlockId, unlockId]);
    const afterUnlock = await credentialIds();

    expect(afterUnlock).toEqual(afterSetup);

    await page.getByRole('button', { name: 'Lock vault now', exact: true }).click();

    await expect(usePasskey).toBeEnabled();

    expect(assertions).toEqual([unlockId, unlockId]);

    await usePasskey.click();

    await expect(page.getByLabel('Your note', { exact: true })).toBeEditable();

    expect(assertions).toEqual([unlockId, unlockId, unlockId]);

    await expect(page.locator('app-consent-notice, app-browser-privacy')).toHaveCount(0);

    expect(telemetryRequests).toBe(0);

    expect(prfSent).toBe(false);
  });
});

async function expectWrongPurpose(page: Page, origin: string, path: string, credentialId: string): Promise<void> {
  const session = await page.request.get(`${origin}/api/auth/session`);
  const { csrfToken } = await session.json();
  const headers = { origin, 'x-csrf-token': csrfToken };
  const options = await page.request.post(`${origin}/api/auth${path}/options`, { headers, data: {} });

  expect(options.ok()).toBe(true);

  const {
    challengeId,
    options: challenge,
  }: {
    challengeId: string;
    options: { rpId: string; allowCredentials?: { id: string }[] };
  } = await options.json();
  const encodedId = Buffer.from(credentialId, 'base64').toString('base64url');

  expect(challenge.rpId).toBe(new URL(origin).hostname);
  expect(challenge.allowCredentials?.map(({ id }) => id) ?? []).not.toContain(encodedId);

  const response = await page.request.post(`${origin}/api/auth${path}/verify`, {
    headers,
    data: {
      challengeId,
      response: {
        id: encodedId,
        rawId: encodedId,
        type: 'public-key',
        clientExtensionResults: {},
        response: { clientDataJSON: 'AQ', authenticatorData: 'AQ', signature: 'AQ' },
      },
    },
  });
  const error: unknown = await response.json();

  expect(response.status()).toBe(400);
  expect(error).toEqual({ error: 'passkey_invalid' });
}
