import { readMailCode } from '@visomi-stack/dev-testing';

import { test, expect, authPage, sitePage, password, signup, openAccount } from './support/fixtures';

function hostOf(url: string, surface: string): string {
  const origin = new URL(url);

  origin.hostname = `${surface}.stack.localhost`;

  return origin.origin;
}

test(
  'follows a legacy sign-in link from the site and keeps its legacy return target',
  { tag: ['@gateway', '@sign-in', '@session'] },
  async ({ page }) => {
    const query = new URLSearchParams({ returnTo: '/app/en/home' });
    const legacy = sitePage(`/app/en/auth/sign-in?${query}`);
    const redirect = await page.request.head(legacy, { maxRedirects: 0 });

    expect(redirect.status()).toBe(301);
    expect(redirect.headers()['location']).toBe(authPage(`/en/sign-in?${query}`));

    await page.goto(legacy);

    await page.getByRole('link', { name: 'Use a password', exact: true }).click();

    await expect(page).toHaveURL(authPage('/en/sign-in/password?returnTo=%2Fhome'));
  },
);

test(
  'opens the isolated vault from an authenticated app session',
  { tag: ['@gateway', '@sign-in'] },
  async ({ page }) => {
    await signup(page);

    const app = hostOf(page.url(), 'app');
    const auth = hostOf(page.url(), 'auth');
    const vault = hostOf(page.url(), 'vault');
    const authDocument = await page.request.get(`${auth}/en/sign-up`, { maxRedirects: 0 });

    expect(authDocument.status()).toBe(302);

    const appDocument = await page.request.get(`${app}/en/home`);
    const appPolicy = appDocument.headers()['content-security-policy'];

    expect(appPolicy).toContain("default-src 'none'");
    expect(appPolicy).toContain("base-uri 'none'");
    expect(appPolicy).not.toContain('wasm-unsafe-eval');
    expect(appPolicy).not.toContain('accounts.google.com');

    const link = page.getByRole('link', { name: 'Vault example', exact: true }).first();

    await expect(link).toHaveAttribute('href', `${vault}/en/`);

    const [vaultDocument] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${vault}/en/` &&
          response.request().isNavigationRequest() &&
          !response.headers()['location'],
      ),
      link.click(),
    ]);

    expect(vaultDocument.status()).toBe(200);

    const vaultPolicy = vaultDocument.headers()['content-security-policy'];

    expect(vaultPolicy).toContain("default-src 'none'");
    expect(vaultPolicy).toContain("'wasm-unsafe-eval'");
    expect(vaultPolicy).not.toContain('accounts.google.com');
    const markup = await vaultDocument.text();
    const nonce = markup.match(/ngcspnonce="([^"]+)"/i)?.[1];

    expect(markup).toContain('<app-authenticated-shell');
    expect(markup).toContain('href="/en/"');
    expect(markup).toContain(`href="${app}/en/home"`);
    expect(vaultPolicy).toContain("img-src 'self' data: blob:");
    expect(markup).not.toContain('__VISOMI_CSP_NONCE__');
    expect(nonce).toBeTruthy();
    expect(vaultPolicy).toContain(`'nonce-${nonce}'`);

    await expect(page).toHaveURL(`${vault}/en/`);

    const shell = page.locator('app-authenticated-shell');
    const primary = shell.getByRole('navigation', { name: 'Primary navigation', exact: true });
    const activeVault = primary.getByRole('link', { name: 'Vault example', exact: true });

    await expect(activeVault).toHaveAttribute('href', '/en/');

    await expect(activeVault).toHaveAttribute('aria-current', 'page');

    await expect(primary.getByRole('link', { name: 'Home', exact: true })).toHaveAttribute('href', `${app}/en/home`);

    await expect(primary.getByRole('link', { name: 'Cloud example', exact: true })).toHaveAttribute(
      'href',
      `${app}/en/db-example/cloud`,
    );

    const brand = shell.getByRole('img', { name: 'Visomi Stack' });

    await expect(brand).toBeVisible();

    await expect(brand).toHaveJSProperty('currentSrc', `${vault}/brand/logotype-stack.svg`);

    await expect.poll(() => brand.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

    const isotype = await page.request.get(`${vault}/brand/isotype.svg`);

    expect(isotype.ok()).toBe(true);

    const menu = await openAccount(page);

    await expect(menu.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('href', `${app}/en/account`);

    await expect(menu.getByRole('link', { name: 'Security', exact: true })).toHaveAttribute(
      'href',
      `${app}/en/security`,
    );

    await expect(menu.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();

    const [telemetry, foreign, cloud] = await Promise.all([
      page.request.get(`${vault}/telemetry/config`),
      page.request.get(`${vault}/api/auth/session`, { headers: { origin: app } }),
      page.request.get(`${vault}/api/example/cloud/policy`),
    ]);

    expect(telemetry.status()).toBe(404);
    expect(foreign.status()).toBe(403);
    expect(cloud.status()).toBe(404);

    const cookies = await page.context().cookies([auth, app, vault]);
    const sessions = cookies.filter(({ name }) => /^visomi\.(auth|app|vault)$/.test(name));

    expect(sessions.map(({ name }) => name).sort()).toEqual(['visomi.app', 'visomi.auth', 'visomi.vault']);
    expect(new Set(sessions.map(({ value }) => value)).size).toBe(3);
    for (const origin of [auth, app, vault]) {
      const surface = new URL(origin).hostname.split('.')[0];
      const cookie = sessions.find(({ name }) => name === `visomi.${surface}`);

      expect(cookie).toMatchObject({ domain: new URL(origin).hostname, httpOnly: true, path: '/' });
    }

    const appCookie = sessions.find(({ name }) => name === 'visomi.app')!;

    for (const name of ['visomi.app', 'visomi.vault']) {
      const denied = await page.request.get(`${vault}/api/example/vault/workspaces`, {
        headers: { cookie: `${name}=${appCookie.value}` },
      });

      expect(denied.status()).toBe(401);
    }

    for (const origin of [auth, app, hostOf(app, 'site')]) {
      const unavailable = await page.request.get(`${origin}/socket.io/?EIO=4&transport=polling`);

      expect(unavailable.status()).toBe(403);
    }

    const connected = await page.evaluate(() => {
      return new Promise<boolean>((resolve) => {
        const endpoint = new URL('/socket.io/?EIO=4&transport=websocket', window.location.href);

        endpoint.protocol = 'ws:';
        const socket = new WebSocket(endpoint);

        socket.onmessage = (event) => {
          const accepted = typeof event.data === 'string' && event.data.startsWith('0');

          socket.close();
          resolve(accepted);
        };
        socket.onerror = () => resolve(false);
      });
    });

    expect(connected).toBe(true);

    const rawTemplate = await page.request.get(`${vault}/en/index.csr.html`, {
      headers: { 'sec-fetch-dest': 'empty' },
    });

    expect(rawTemplate.status()).toBe(404);

    await menu.getByRole('button', { name: 'Sign out', exact: true }).click();

    await expect(page).toHaveURL(`${auth}/en/sign-in?signedOut=1`);

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

    for (const origin of [auth, app, vault]) {
      const revoked = await page.request.get(`${origin}/api/auth/session`);

      const session = await revoked.json();

      expect(session).toMatchObject({ access: 'anonymous' });
    }
  },
);

test(
  'returns sign-up and sign-in to the vault and revokes all three host sessions from the app',
  { tag: ['@sign-in', '@sign-up', '@session'] },
  async ({ page }) => {
    const vaultPath = '/';
    const email = await signup(page, undefined, vaultPath);
    const vault = hostOf(page.url(), 'vault');
    const auth = hostOf(page.url(), 'auth');
    const app = hostOf(page.url(), 'app');

    await expect(page).toHaveURL(`${vault}/en${vaultPath}`);

    await page.goto(`${app}/en/security/sessions`);

    const snapshot = await page.request.get(`${app}/api/auth/session`);
    const { csrfToken } = await snapshot.json();
    const listing = await page.request.get(`${app}/api/auth/sessions`);
    const { sessions } = await listing.json();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ current: true });

    const revoked = await page.request.delete(`${app}/api/auth/sessions/${sessions[0].id}`, {
      headers: { origin: app, 'x-csrf-token': csrfToken },
    });

    expect(revoked.status()).toBe(204);

    for (const origin of [auth, app, vault]) {
      const response = await page.request.get(`${origin}/api/auth/session`);

      const session = await response.json();

      expect(session).toMatchObject({ access: 'anonymous' });
    }

    // A separate tab shares the revoked cookies without racing the app tab’s session refresh.
    const returning = await page.context().newPage();

    await returning.goto(`${vault}/en${vaultPath}`);

    const query = new URLSearchParams({ returnTo: vaultPath });

    await expect(returning).toHaveURL(`${auth}/en/sign-in?${query}`);

    await returning.getByRole('link', { name: 'Use a password', exact: true }).click();

    await returning.getByLabel('Email address', { exact: true }).fill(email);

    await returning.getByLabel('Password', { exact: true }).fill(password);

    await returning.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(returning.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();

    const verification = await readMailCode(email);

    await returning.getByLabel('Verification code', { exact: true }).fill(verification);

    await expect(returning).toHaveURL(`${vault}/en${vaultPath}`);
  },
);
