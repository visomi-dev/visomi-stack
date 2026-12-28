import {
  authClientHeaders,
  expect,
  expireSession,
  passkeySignup,
  test,
  vaultUnlockUrl,
  virtualPasskey,
} from './support/fixtures';

test.describe('Vault passkey setup in Chromium', { tag: '@vault-setup' }, () => {
  // eslint-disable-next-line playwright/no-skipped-test
  test.skip(({ browserName }) => browserName !== 'chromium', 'Requires a Chromium virtual authenticator');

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
});
