import type { Locator, Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  vaultPage,
  appPage,
  openAccount,
  authClientHeaders,
  saveRecoveryKey,
  expect,
  expireSession,
  logout,
  passkeySignup,
  password,
  signup,
  test,
  vaultUnlockUrl,
  virtualPasskey,
} from './support/fixtures';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

async function expectCenteredCard(card: Locator): Promise<void> {
  await expect(card).toBeVisible();

  const offset = await card.evaluate((element) => {
    const cardBounds = element.getBoundingClientRect();
    const container = element.parentElement!.getBoundingClientRect();

    return Math.abs(cardBounds.left + cardBounds.width / 2 - (container.left + container.width / 2));
  });

  expect(offset).toBeLessThanOrEqual(1);
}

test(
  'opens the Vault navigation item without offering a separate vault when the API is unavailable',
  { tag: '@vault-setup' },
  async ({ page }) => {
    await page.route('**/api/example/{vault,cloud}/policy', (route) => route.fulfill({ status: 404 }));

    await page.goto(vaultPage('/en/'));

    await expect(page).toHaveURL(/\/sign-in/);

    await signup(page);

    const primary = page.locator('app-sidebar').getByRole('navigation', { name: 'Primary navigation' });

    await expect(primary.getByRole('link').last()).toHaveText('Vault example');

    await expect(primary.getByRole('link', { name: 'Cloud example', exact: true })).toHaveCount(0);

    await primary.getByRole('link', { name: 'Vault example', exact: true }).click();

    await expect(page).toHaveURL(vaultPage('/en/'));

    await expect(page.getByRole('heading', { name: 'Vault example', level: 1 })).toBeVisible();

    await expect(
      page.getByRole('status').filter({ hasText: 'The Vault backup service is unavailable right now.' }),
    ).toBeVisible();

    await expect(page.getByRole('button', { name: 'Set up my vault', exact: true })).toHaveCount(0);

    await expect(page.getByRole('heading', { name: 'Local-only sample', exact: true })).toHaveCount(0);

    await expect(page.locator('app-pin-input')).toHaveCount(0);
  },
);

test(
  'shows an unavailable backup state in Spanish without enabling another storage mode',
  { tag: ['@vault-setup', '@backup'] },
  async ({ page }) => {
    await page.route('**/api/example/vault/policy', async (route) => {
      const response = await route.fetch();
      const profile = await response.json();

      delete profile.objectBackups;

      await route.fulfill({ response, json: profile });
    });

    await signup(page);

    await page.goto(vaultPage('/es/'));

    const heading = page.getByRole('heading', { level: 1, name: /bóveda|vault/i });

    await expect(heading).toBeVisible();

    await expect(
      page.getByRole('status').filter({ hasText: 'Por ahora no se pueden guardar respaldos de la bóveda.' }),
    ).toBeVisible();

    await expect(page.getByRole('button', { name: 'Configurar mi bóveda', exact: true })).toHaveCount(0);

    await expect(page.locator('app-pin-input')).toHaveCount(0);
  },
);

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

    await saveRecoveryKey(page);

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

    // The app inserts Cloud example above Vault example after its availability check.
    await expect(primary.getByRole('link', { name: 'Cloud example', exact: true })).toBeVisible();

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

    await saveRecoveryKey(page);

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

    await saveRecoveryKey(page);

    await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();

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

  test(
    'hard reload keeps an unconfigured Vault in the verified passkey session',
    { tag: '@session' },
    async ({ page, browser }) => {
      const { cdp, credentialIds } = await virtualPasskey(page);
      const email = await passkeySignup(page);
      const registered = await credentialIds();

      expect(registered).toHaveLength(1);

      await page.locator('app-sidebar').getByRole('link', { name: 'Vault example', exact: true }).click();

      const setup = page.getByRole('button', { name: 'Set up my vault', exact: true });

      await expect(setup).toBeVisible();

      async function reloadVault() {
        const url = page.url();
        const document = page.waitForResponse(
          (response) => response.request().isNavigationRequest() && response.url() === url,
        );

        await cdp.send('Page.reload', { ignoreCache: true });

        return document;
      }

      async function expectAuthenticatedReload() {
        const url = page.url();
        const cookies = await page.context().cookies(url);
        const response = await reloadVault();
        const html = await response.text();

        expect(cookies.some(({ name }) => name === 'visomi.vault')).toBe(true);

        expect(response.status()).toBe(200);
        expect(html).toMatch(/"auth-initial-session":\{"available":true,"session":\{[^<]+?"access":"full"/);

        await expect(page).toHaveURL(url);

        await expect(page.getByRole('heading', { name: 'Vault example', exact: true })).toBeVisible();

        await expect(page.getByRole('heading', { name: 'Unlock your vault', exact: true })).toHaveCount(0);

        const session = await page.request.get(new URL('/api/auth/session', url).href);
        const state: unknown = await session.json();

        expect(state).toMatchObject({ access: 'full', user: { emailVerified: true }, method: 'passkey' });
      }

      await expectAuthenticatedReload();

      await setup.click();

      await page.evaluate(() => {
        Object.defineProperty(navigator.credentials, 'get', {
          value: async () => {
            throw new DOMException('Synthetic user cancellation', 'NotAllowedError');
          },
        });
      });

      const passkey = page.getByRole('button', { name: 'Set up with a passkey', exact: true });

      await passkey.click();

      await expect(page.getByRole('alert')).toContainText('The passkey request didn’t complete.');

      const afterCancellation = await credentialIds();

      expect(afterCancellation).toHaveLength(registered.length + 1);

      await expect(passkey).toBeEnabled();

      await expectAuthenticatedReload();

      await expect(passkey).toBeVisible();

      await expect(page.getByRole('button', { name: 'Use a PIN on this device', exact: true })).toHaveCount(0);

      const workspace = new URL(page.url());
      const returnTo = workspace.pathname.replace('/en', '') + workspace.search;
      const anonymous = await browser.newContext({ extraHTTPHeaders: authClientHeaders() });

      try {
        const response = await anonymous.request.get(workspace.href);
        const redirect = new URL(response.url());

        expect(response.status()).toBe(200);
        expect(redirect.pathname).toBe('/en/sign-in');
        expect(redirect.searchParams.get('returnTo')).toBe(returnTo);
      } finally {
        await anonymous.close();
      }

      await expireSession(email);

      const response = await reloadVault();

      expect(response.status()).toBe(303);

      await expect(page).toHaveURL(
        (url) => url.pathname === '/en/sign-in' && url.searchParams.get('returnTo') === returnTo,
      );

      await page.getByRole('button', { name: 'Sign in with a passkey', exact: true }).click();

      await expect(page).toHaveURL(workspace.href);

      await expect(passkey).toBeVisible();

      await page.goto(vaultUnlockUrl(workspace));

      await expect(page).toHaveURL(workspace.href);

      await expect(passkey).toBeVisible();
    },
  );

  test('offers PIN after a vault registration on an authenticator without PRF', async ({ page }, info) => {
    const { credentialIds } = await virtualPasskey(page, false);

    await passkeySignup(page, 'vault-setup-fixture@example.test');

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

    await saveRecoveryKey(page);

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

    await saveRecoveryKey(page);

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
