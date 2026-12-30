import { securityHeaders, initializeObservability } from '@visomi-stack/web-backend-shared';
import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import { createGatewayApp } from './app';
import { webOrigins } from './web-origins';

const origins = webOrigins(
  {
    NODE_ENV: 'production',
    SITE_ORIGIN: 'https://public.example.test',
    REDIRECT_AUTH_ORIGIN: 'https://auth.example.test',
    REDIRECT_APP_ORIGIN: 'https://app.example.test',
    REDIRECT_VAULT_ORIGIN: 'https://vault.example.test',
  },
  443,
);

const renderAngular: RequestHandler = (_request, response) => {
  response.type('html').send('<p>Angular</p>');
};

function fixture(runtime?: ReturnType<typeof initializeObservability>) {
  return createGatewayApp({
    origins,
    observability: runtime,
    api: {
      createApp:
        ({ observeRequest }) =>
        (request, response) =>
          response.json({ private: observeRequest?.(request) === false }),
      authConfig: vi.fn(),
      createAuthentication: vi.fn(),
    },
    auth: { middleware: [], googleEnabled: true },
    site: {
      clientDirectory: '/synthetic/site',
      handler: (_request, response, _next, locals) => response.json({ app: locals.appOrigin, auth: locals.authOrigin }),
    },
    application: {
      clientDirectory: '/synthetic/browser',
      createApp: () => renderAngular,
    },
  });
}

async function receive(
  app: ReturnType<typeof fixture>,
  pathname: string,
  host = 'public.example.test',
  method = 'GET',
  extra = {},
) {
  const headers = vi.fn();
  const result = await dispatch(app, pathname, headers, { host, ...extra }, method);

  return { ...result, headers: headers.mock.calls[0][0] };
}

describe('single public origin', () => {
  it('applies strict first-party policy to Astro and a nonce and WASM to all Angular documents', async () => {
    const app = fixture();
    const site = await receive(app, '/es/');
    const signIn = await receive(app, '/app/en/auth/sign-in');
    const vault = await receive(app, '/app/es/vault');

    expect(site.body).toEqual({ app: '/app', auth: '/app' });

    for (const rendered of [site, signIn, vault]) {
      expect(rendered.status).toBe(200);
      const policy = rendered.headers['content-security-policy'];

      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("font-src 'self'");
      expect(policy).not.toMatch(/https:|accounts\.google\.com|unsafe-inline|'unsafe-eval'/);
      expect(policy.includes("'wasm-unsafe-eval'")).toBe(rendered !== site);
      expect(policy.includes("'nonce-")).toBe(rendered !== site);
    }

    expect(() => securityHeaders({ singleOrigin: true, google: true })).toThrow('split mode');
  });

  it.each([
    ['/app/es/sign-up?returnTo=%2Fhome', '/app/es/auth/sign-up?returnTo=%2Fhome'],
    [
      '/app/es/sign-up?next=//evil.example&next=%2F%2Fevil.example',
      '/app/es/auth/sign-up?next=//evil.example&next=%2F%2Fevil.example',
    ],
    ['/app/en/db-example?fixture=safe', '/app/en/vault/db-example?fixture=safe'],
    ['/app/es/db-example/vault?example=safe', '/app/es/vault?example=safe'],
    ['/app/en/security?tenantId=synthetic', '/app/en/vault/security?tenantId=synthetic'],
    ['/app/en/security?sample=vault-backup', '/app/en/vault/security?sample=vault-backup'],
    ['/app/en/notifications', '/app/en/vault/notifications'],
  ])('redirects old %s to %s', async (from, to) => {
    const redirect = await receive(fixture(), from);

    expect(redirect).toMatchObject({ status: 302, headers: { location: to, 'cache-control': 'no-store' } });
  });

  it('redirects the application mount to the default locale with its query intact', async () => {
    const redirect = await receive(fixture(), '/app?fixture=safe');

    expect(redirect).toMatchObject({
      status: 302,
      headers: { location: '/app/en/?fixture=safe', 'cache-control': 'no-store' },
    });
  });

  it.each([['/app/es/unlock?sample=synthetic', '/app/es/vault/unlock?sample=synthetic']])(
    'redirects the flat vault unlock alias %s',
    async (from, to) => {
      const redirected = await receive(fixture(), from);

      expect(redirected).toMatchObject({ status: 302, headers: { location: to, 'cache-control': 'no-store' } });
    },
  );

  it.each([
    ['auth.example.test', '/en/sign-in?returnTo=%2Fhome', '/app/en/auth/sign-in?returnTo=%2Fhome'],
    ['app.example.test', '/es/account', '/app/es/account'],
    ['vault.example.test', '/en/unlock?fixture=safe', '/app/en/vault/unlock?fixture=safe'],
    ['auth.example.test', '/app/en/auth/sign-in', '/app/en/auth/sign-in'],
    ['app.example.test', '/app/en/home', '/app/en/home'],
    ['vault.example.test', '/app/en/vault/unlock', '/app/en/vault/unlock'],
    ['auth.example.test', '/', '/app/en/auth/sign-in'],
    ['vault.example.test', '/es', '/app/es/vault'],
    ['vault.example.test', '/en/vault', '/app/en/vault'],
    ['vault.example.test', '/es/sign-in', '/app/es/auth/sign-in'],
  ])('retires %s for document requests only', async (host, from, to) => {
    const app = fixture();

    for (const method of ['GET', 'HEAD']) {
      const redirect = await receive(app, from, host, method);

      const hop = to.replace(/^\/app(?=\/)/, '/moved');

      expect(redirect).toMatchObject({
        status: 302,
        headers: { location: origins.site + hop, 'cache-control': 'no-store' },
      });
      const moved = await receive(app, hop, 'public.example.test', method);

      expect(moved).toMatchObject({
        status: 302,
        headers: { location: to, 'cache-control': 'no-store', 'clear-site-data': '"cache"' },
      });
      const rendered = await receive(app, to, 'public.example.test', method);

      expect(rendered.status).toBe(200);
    }

    for (const [path, method] of [
      [from, 'POST'],
      ['/api/auth/session', 'GET'],
      ['/en/main.js', 'GET'],
    ]) {
      const missing = await receive(app, path, host, method);

      expect(missing).toMatchObject({ status: 404 });
    }

    const health = await receive(app, '/healthz', host);

    expect(health).toMatchObject({ status: 200 });
  });

  it('relocates a retired document URL only when the fetch destination permits navigation', async () => {
    const app = fixture();
    const path = '/en/sign-in';
    const host = 'auth.example.test';
    const document = await receive(app, path, host, 'GET', { 'sec-fetch-dest': 'document' });
    const script = await receive(app, path, host, 'GET', { 'sec-fetch-dest': 'script' });

    expect(document).toMatchObject({
      status: 302,
      headers: { location: `${origins.site}/moved/en/auth/sign-in`, 'cache-control': 'no-store' },
    });
    expect(script).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
      headers: { 'cache-control': 'no-store' },
    });
    expect(script.headers.location).toBeUndefined();
  });

  it('serves the Railway health probe without accepting the health host for document requests', async () => {
    const app = fixture();
    const host = 'healthcheck.railway.app';

    await expect(receive(app, '/healthz', host)).resolves.toMatchObject({ status: 200 });

    await expect(receive(app, '/en/', host)).resolves.toMatchObject({
      status: 404,
      body: { error: 'not_found' },
      headers: { 'cache-control': 'no-store' },
    });
  });

  it.each([
    '//outside.example.test',
    '/%2foutside.example.test',
    '/%5coutside.example.test',
    '/\\outside',
    '/../outside',
  ])('rejects unsafe relocation path %s', async (path) => {
    const app = fixture();
    const retired = await receive(app, `/en${path}`, 'app.example.test');
    const moved = await receive(app, `/moved/en${path}`);

    expect(retired.status).toBe(404);
    expect(moved.status).toBe(404);
    expect(retired.headers.location).toBeUndefined();
    expect(moved.headers.location).toBeUndefined();
  });

  it('allows and suppresses observation for the OAuth callback while leaving legacy completion closed', async () => {
    const app = fixture();
    const callback = await receive(app, '/api/auth/google/callback?code=synthetic&state=synthetic');
    const old = await receive(app, '/api/auth/google/complete', 'public.example.test', 'POST');

    expect(callback).toMatchObject({ status: 200, body: { private: true } });
    expect(old.status).toBe(404);
  });

  it('keeps the API allowlist and origin checks and leaves vault documents and API operations unobserved', async () => {
    const lines: string[] = [];
    const telemetry = initializeObservability({
      service: 'web-gateway',
      version: '0.0.1',
      destination: { write: (line) => lines.push(line) },
    });
    const app = fixture(telemetry);

    try {
      const vault = await receive(app, '/app/en/vault');

      expect(vault).toMatchObject({ status: 200 });

      const notifications = await receive(app, '/app/en/vault/notifications');

      expect(notifications).toMatchObject({ status: 200 });

      const credentials = await receive(app, '/api/auth/passkeys/vault-credentials');

      expect(credentials).toMatchObject({
        status: 200,
        body: { private: true },
      });
      const vaultApi = await receive(app, '/api/example/vault/policy');

      expect(vaultApi).toMatchObject({ status: 200, body: { private: true } });
      const vaultSession = await receive(app, '/api/auth/session', 'public.example.test', 'GET', {
        'x-vault-page': '1',
      });

      expect(vaultSession).toMatchObject({ status: 200, body: { private: true } });
      expect(lines).toEqual([]);

      const unknown = await receive(app, '/api/auth/handoff/issue');

      expect(unknown).toMatchObject({ status: 404 });
      const foreign = await receive(app, '/api/auth/session', 'public.example.test', 'GET', {
        origin: 'https://foreign.example.test',
      });
      const cloudApi = await receive(app, '/api/example/cloud/policy');
      const cloud = await receive(app, '/app/en/db-example/cloud');

      expect(foreign).toMatchObject({ status: 403 });
      expect(cloudApi).toMatchObject({ status: 200, body: { private: false } });
      expect(cloud).toMatchObject({ status: 200 });
      expect(lines).toHaveLength(3);
    } finally {
      await telemetry.shutdown();
    }
  });
});
