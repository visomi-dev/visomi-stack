import { test, expect, signup } from './support/fixtures';

function hostOf(url: string, surface: string): string {
  const origin = new URL(url);

  origin.hostname = `${surface}.stack.localhost`;

  return origin.origin;
}

test(
  'opens the isolated vault from an authenticated app session',
  { tag: ['@gateway', '@sign-in'] },
  async ({ page }) => {
    await signup(page);

    const app = hostOf(page.url(), 'app');
    const auth = hostOf(page.url(), 'auth');
    const vault = hostOf(page.url(), 'vault');
    const authDocument = await page.request.get(`${auth}/app/en/auth/sign-up`, { maxRedirects: 0 });

    expect(authDocument.status()).toBe(302);

    const appDocument = await page.request.get(`${app}/app/en/home`);
    const appPolicy = appDocument.headers()['content-security-policy'];

    expect(appPolicy).toContain("default-src 'none'");
    expect(appPolicy).toContain("base-uri 'none'");
    expect(appPolicy).not.toContain('wasm-unsafe-eval');
    expect(appPolicy).not.toContain('accounts.google.com');

    const link = page.getByRole('link', { name: 'Vault example', exact: true }).first();

    await expect(link).toHaveAttribute('href', `${vault}/app/en/db-example/vault`);

    const [vaultDocument] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${vault}/app/en/db-example/vault` &&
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

    expect(markup).toContain('<app-vault-layout');
    expect(markup).not.toContain('__VISOMI_CSP_NONCE__');
    expect(nonce).toBeTruthy();
    expect(vaultPolicy).toContain(`'nonce-${nonce}'`);

    await expect(page).toHaveURL(`${vault}/app/en/db-example/vault`);

    await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();

    const [telemetry, foreign, cloud] = await Promise.all([
      page.request.get(`${vault}/telemetry/config`),
      page.request.get(`${vault}/api/auth/session`, { headers: { origin: app } }),
      page.request.get(`${vault}/api/example/cloud/policy`),
    ]);

    expect(telemetry.status()).toBe(404);
    expect(foreign.status()).toBe(403);
    expect(cloud.status()).toBe(404);

    const rawTemplate = await page.request.get(`${vault}/app/en/index.csr.html`, {
      headers: { 'sec-fetch-dest': 'empty' },
    });

    expect(rawTemplate.status()).toBe(404);

    await page.getByRole('button', { name: 'Sign out', exact: true }).click();

    await expect(page).toHaveURL(`${auth}/app/en/auth/sign-in`);

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

    const revoked = await page.request.get(`${app}/api/auth/session`);

    const session = await revoked.json();

    expect(session).toMatchObject({ access: 'anonymous' });
  },
);
