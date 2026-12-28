import type { Page, Request, Response, TestInfo } from '@playwright/test';

import {
  authClientHeaders,
  saveRecoveryWords,
  expect,
  expireSession,
  passkeySignup,
  test,
  vaultUnlockUrl,
  virtualPasskey,
} from './support/fixtures';
import { firstDocument, expectAuthenticatedDocument, observeHydration } from './support/session-reload';
import { note, setupVault, saveNote, setupPinVault } from './support/vault-reload-setup';
import { expectSignInRedirect } from './support/session-redirect';

const vaultApi = '/api/example/vault/';

test.beforeEach(async ({ context }) => {
  await observeHydration(context);
});

async function reloadHomeFromOpenVault(page: Page, info: TestInfo, label: string) {
  await page.getByRole('link', { name: label, exact: true }).first().click();

  await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();

  const url = page.url();

  expect(new URL(url).pathname.endsWith('/home')).toBe(true);

  await expectAuthenticatedDocument(page, info, url, note, () => page.reload());

  await expect(page).toHaveURL(url);

  await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible();
}

function trackSignInVaultRequests(page: Page) {
  let signInReceived = false;
  let vaultRequests = 0;
  const markSignIn = (response: Response) => {
    if (response.request().isNavigationRequest() && new URL(response.url()).pathname === '/en/sign-in') {
      signInReceived = true;
    }
  };
  const traceVault = (request: Request) => {
    vaultRequests += Number(signInReceived && new URL(request.url()).pathname.startsWith(vaultApi));
  };

  page.on('response', markSignIn);
  page.on('request', traceVault);

  return () => {
    page.off('response', markSignIn);
    page.off('request', traceVault);

    return { signInReceived, vaultRequests };
  };
}

test(
  'hard reload locks a configured passkey vault with a live session and keeps the note URL',
  { tag: ['@vault-unlock', '@session'] },
  async ({ page, browser, browserName }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(
      browserName !== 'chromium',
      'Requires a real WebAuthn PRF assertion from a Chromium virtual authenticator',
    );
    const { cdp, credentialIds } = await virtualPasskey(page);
    const email = await passkeySignup(page);
    const accountKeys = await credentialIds();
    const assertions: string[] = [];

    cdp.on('WebAuthn.credentialAsserted', ({ credential }) => assertions.push(credential.credentialId));

    await setupVault(page);

    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();

    await saveRecoveryWords(page);

    await saveNote(page);

    const url = page.url();
    const unlockUrl = vaultUnlockUrl(url);
    const editor = page.getByLabel('Your note', { exact: true });
    const locked = page.getByRole('region', { name: 'Unlock your vault', exact: true });
    const unlock = locked.getByRole('button', { name: 'Use a passkey', exact: true });

    await expect(editor).toHaveValue(note);

    const enrolled = await credentialIds();
    const registered = enrolled.filter((id) => !accountKeys.includes(id));

    expect(registered).toHaveLength(1);
    expect(assertions).toEqual(registered);

    await page.setViewportSize({ width: 390, height: 844 });

    // Start from a previously configured vault opened with its stored credential.
    await expectAuthenticatedDocument(page, info, url, note, () => page.goto(url));

    await expect(page).toHaveURL(unlockUrl);

    await unlock.click();

    await expect(editor).toHaveValue(note);

    const beforeReload = [...registered, ...registered];

    expect(assertions).toEqual(beforeReload);

    const reload = () => cdp.send('Page.reload', { ignoreCache: true });

    await expectAuthenticatedDocument(page, info, url, note, reload);

    await expect(page).toHaveURL(unlockUrl);

    await expect(unlock).toBeEnabled();

    await expect(locked.getByText('Use your passkey to view your data.', { exact: true })).toBeVisible();

    await expect(
      page.getByRole('navigation', { name: 'Primary navigation' }).getByRole('link', { name: 'Home', exact: true }),
    ).toBeVisible();

    await expect(page.locator('app-pin-input')).toHaveCount(0);

    await expect(editor).toHaveCount(0);

    expect(assertions).toEqual(beforeReload);

    await page.evaluate(() => {
      Object.defineProperty(navigator.credentials, 'get', {
        configurable: true,
        value: async () => {
          Reflect.deleteProperty(navigator.credentials, 'get');

          throw new DOMException('Synthetic user cancellation', 'NotAllowedError');
        },
      });
    });

    await unlock.click();

    await expect(page.getByRole('status').filter({ hasText: 'The passkey request didn’t complete.' })).toBeVisible();

    await expect(page).toHaveURL(unlockUrl);

    await expect(editor).toHaveCount(0);

    expect(assertions).toEqual(beforeReload);

    await unlock.click();

    await expect(editor).toHaveValue(note);

    await expect(page).toHaveURL(url);

    expect(assertions).toEqual([...beforeReload, ...registered]);
    const afterUnlock = await credentialIds();

    expect(afterUnlock).toEqual(enrolled);

    const anonymous = await browser.newContext({ extraHTTPHeaders: authClientHeaders() });

    try {
      const response = await anonymous.request.get(unlockUrl, { maxRedirects: 0 });

      expectSignInRedirect(response.status(), response.headers()['location'], unlockUrl);
    } finally {
      await anonymous.close();
    }

    await expireSession(email);

    const expired = firstDocument(page, url);
    const finishTrace = trackSignInVaultRequests(page);

    await reload();

    const redirect = await expired;

    expectSignInRedirect(redirect.status(), redirect.headers()['location'], url);

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

    const { signInReceived, vaultRequests } = finishTrace();

    expect(signInReceived).toBe(true);
    expect(vaultRequests).toBe(0);

    await info.attach('denied-document', {
      body: JSON.stringify({ initialStatus: redirect.status(), destination: 'sign-in', vaultRequests }),
      contentType: 'application/json',
    });

    const beforeSignIn = assertions.length;
    const [verified] = await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === '/api/auth/passkeys/authentication/verify',
      ),
      page.getByRole('button', { name: 'Sign in with a passkey', exact: true }).click(),
    ]);

    expect(verified.status()).toBe(200);
    expect(assertions).toHaveLength(beforeSignIn + 1);

    await expect(page).toHaveURL(unlockUrl);

    await expect(locked).toBeVisible();

    await expect(editor).toHaveCount(0);

    const beforeHome = assertions.length;

    await page.goto('/en/home');

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    await expect(locked).toHaveCount(0);

    await expect(page.getByRole('heading', { name: 'Unlock your private resources', exact: true })).toHaveCount(0);

    expect(assertions).toHaveLength(beforeHome);
  },
);

test(
  'ordinary reload retains the session before and after passkey unlock on Vault and Home',
  { tag: ['@vault-unlock', '@session'] },
  async ({ page, browserName }, info) => {
    // eslint-disable-next-line playwright/no-skipped-test
    test.skip(browserName !== 'chromium', 'Requires Chromium virtual WebAuthn PRF');
    const { cdp } = await virtualPasskey(page);

    await passkeySignup(page);

    await setupVault(page);

    await page.getByRole('button', { name: 'Set up with a passkey', exact: true }).click();

    await saveRecoveryWords(page);

    await saveNote(page);

    const url = page.url();
    const locked = vaultUnlockUrl(url);
    const editor = page.getByLabel('Your note', { exact: true });
    const unlock = page.getByRole('button', { name: 'Use a passkey', exact: true });

    await page.setViewportSize({ width: 390, height: 844 });

    await page.reload();

    await expect(page).toHaveURL(locked);

    let assertions = 0;

    cdp.on('WebAuthn.credentialAsserted', () => assertions++);

    await expectAuthenticatedDocument(page, info, locked, note, () => page.reload());

    await expect(unlock).toBeEnabled();

    expect(assertions).toBe(0);

    await unlock.click();

    await expect(editor).toHaveValue(note);

    await expect(page).toHaveURL(url);

    await expectAuthenticatedDocument(page, info, url, note, () => page.reload());

    await expect(page).toHaveURL(locked);

    expect(assertions).toBe(1);

    await unlock.click();

    await expect(editor).toHaveValue(note);

    await reloadHomeFromOpenVault(page, info, 'Home');

    expect(assertions).toBe(2);
  },
);

test(
  'ordinary reload retains the session before and after PIN unlock on Vault and Home',
  { tag: ['@vault-unlock', '@session'] },
  async ({ page }, info) => {
    await setupPinVault(page);

    await saveNote(page);

    const url = page.url().replace('/en/', '/es/');
    const unlockUrl = vaultUnlockUrl(url);
    const pin = page.getByLabel('PIN de desbloqueo local', { exact: true });
    const editor = page.getByLabel('Tu nota', { exact: true });

    await page.setViewportSize({ width: 390, height: 844 });

    // Finish the initial session and policy reads before reloading the unlock document.
    await expectAuthenticatedDocument(page, info, unlockUrl, note, () => page.goto(unlockUrl));

    await expectAuthenticatedDocument(page, info, unlockUrl, note, () => page.reload());

    await expect(page).toHaveURL(unlockUrl);

    await pin.fill('048261');

    await expect(editor).toHaveValue(note);

    await expectAuthenticatedDocument(page, info, url, note, () => page.reload());

    await expect(page).toHaveURL(unlockUrl);

    await pin.fill('048261');

    await expect(editor).toHaveValue(note);

    await reloadHomeFromOpenVault(page, info, 'Inicio');
  },
);
