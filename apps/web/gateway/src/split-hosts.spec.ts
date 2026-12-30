import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { initializeObservability } from '@visomi-stack/web-backend-shared';
import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule, EmbeddedAuthentication } from './api-module';
import { createGatewayApp } from './app';
import type { ApplicationModule, AuthSnapshot } from './application-module';
import type { SplitOrigins } from './web-origins';

const origins = {
  mode: 'split' as const,
  auth: 'https://auth.example.test',
  app: 'https://app.example.test',
  site: 'https://site.example.test',
  vault: 'https://vault.example.test',
};
const anonymous: AuthSnapshot = {
  access: 'anonymous',
  authenticated: false,
  user: null,
  method: null,
  nextStep: null,
};
const full: AuthSnapshot = {
  ...anonymous,
  access: 'full',
  authenticated: true,
};
const target = '/en/';
const proof = 'V'.repeat(43);
const challenge = createHash('sha256').update(proof).digest('base64url');
const code = 'C'.repeat(43);
const proofName = `__Host-visomi.handoff.${challenge}`;

function fixture(options: Partial<Parameters<typeof createGatewayApp>[0]> = {}) {
  const issue = vi.fn().mockResolvedValue(code);
  const exchange = vi.fn().mockResolvedValue('/app/en/db-example/vault');
  const restore = vi.fn<RequestHandler>((_request, _response, next) => next());
  const auth: EmbeddedAuthentication = {
    middleware: [restore],
    snapshot: (incoming) => (incoming.headers['x-fixture-authenticated'] === 'true' ? full : anonymous),
    handoff: { issue, exchange },
  };
  const api = {
    exampleApiVersion: 1,
    createApp: vi.fn<ApiModule['createApp']>(
      ({ surface }) =>
        (_request, response) =>
          response.json({ surface }),
    ),
    authConfig: vi.fn(),
    createAuthentication: vi.fn(),
  } satisfies ApiModule;
  const angular: ApplicationModule = {
    clientDirectory: '/synthetic/client',
    createApp:
      ({ authContext }) =>
      (incoming, response, next) => {
        if (/^\/(?:en|es)\//.test(incoming.path)) {
          response.json({ ...authContext?.(incoming), origin: response.locals['requestOrigin'] });
        } else {
          next();
        }
      },
  };
  const app = createGatewayApp({
    api,
    auth,
    origins,
    application: angular,
    authApplication: angular,
    vaultApplication: angular,
    ...options,
  });

  async function request(
    surface: keyof SplitOrigins | 'unknown' | 'probe',
    path: string,
    headers: Record<string, string> = {},
    method?: string,
  ) {
    const special = { unknown: 'unknown.example.test', probe: 'healthcheck.railway.app' };
    const host =
      surface === 'unknown' || surface === 'probe'
        ? special[surface]
        : new URL(((options.origins ?? origins) as SplitOrigins)[surface]).host;
    const received = vi.fn<(value: ReturnType<ServerResponse['getHeaders']>) => void>();
    const result = await dispatch(app, path, received, { host, ...headers }, method);

    return { ...result, headers: received.mock.calls[0][0] };
  }

  return { request, issue, exchange, api, restore, auth };
}

describe('split gateway', () => {
  it.each([
    ['/api/example/vault/recovery-authentication', 'GET'],
    ['/api/example/vault/tenants/tenant/scopes/scope/domains/private-resources/recovery-copies', 'POST'],
    ['/api/example/vault/tenants/tenant/scopes/scope/domains/private-resources/devices/replace-recovery', 'POST'],
  ])('limits the recovery endpoint %s to the vault host', async (path, method) => {
    const { request } = fixture();

    for (const host of ['app', 'auth', 'site'] as const) {
      await expect(request(host, path, {}, method)).resolves.toMatchObject({ status: 404 });
    }

    await expect(request('vault', path, { origin: origins.vault }, method)).resolves.toMatchObject({
      status: 200,
      body: { surface: 'vault' },
    });
  });

  it('uses the exact production host, scopes telemetry, and serves the health probe', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const events: string[] = [];
    const observability = initializeObservability({
      service: 'web-gateway',
      version: '0.0.1',
      destination: { write: (event) => events.push(event) },
    });
    const backupObjects = { get: vi.fn(), put: vi.fn(), delete: vi.fn(), close: vi.fn() };
    const { request, api } = fixture({ observability, exampleHarness: true, backupObjects });

    try {
      for (const surface of ['site', 'app', 'probe'] as const) {
        await expect(request(surface, '/healthz')).resolves.toMatchObject({ status: 200 });
      }

      await expect(request('unknown', '/healthz')).resolves.toMatchObject({ status: 404 });

      await expect(request('site', '/api/auth/session')).resolves.toMatchObject({ status: 404 });

      await expect(request('site', '/en/', { origin: origins.auth })).resolves.toMatchObject({ status: 403 });

      await expect(request('vault', '/api/example/cloud/policy')).resolves.toMatchObject({ status: 404 });

      await expect(
        request('app', '/api/auth/password/sign-in', { origin: origins.app }, 'POST'),
      ).resolves.toMatchObject({
        status: 404,
      });

      const response = await request('vault', '/api/example/vault/policy');

      expect(response).toMatchObject({ status: 200, body: { surface: 'vault' } });
      expect(response.headers['content-security-policy']).toContain('upgrade-insecure-requests');
      expect(api.createApp).toHaveBeenCalledWith(
        expect.objectContaining({
          surface: 'vault',
          exampleHarness: true,
          backupObjects,
          observability: false,
        }),
      );
      expect(events.join('')).not.toContain('example.test');
    } finally {
      vi.unstubAllEnvs();

      await observability.shutdown();
    }
  });

  it('dispatches localized documents, asset requests and their cross-host links', async () => {
    const { request, restore } = fixture();

    await expect(request('auth', '/')).resolves.toMatchObject({ status: 302, headers: { location: '/en/' } });

    await expect(request('auth', '/en/')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/en/sign-in' },
    });

    await expect(request('vault', '/es')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/es/' },
    });

    await expect(request('app', '/en/')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/en/home' },
    });

    await expect(request('app', '/en/main.js')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/absent')).resolves.toMatchObject({ status: 404 });

    expect(restore).not.toHaveBeenCalled();

    await expect(request('app', '/en/db-example/cloud/join')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/en/missing')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/en/home', { 'x-fixture-authenticated': 'true' })).resolves.toMatchObject({
      status: 200,
      body: { session: full },
    });
  });

  it.each([
    ['app', '/app/en/home?one=%2f&one=2', '/en/home?one=%2f&one=2'],
    ['app', '/app/en/auth/sign-in', '/en/sign-in'],
    ['auth', '/app/en/auth', '/en/'],
    ['auth', '/app/en/auth/sign-in?returnTo=%2Fapp%2Fen%2Fhome', '/en/sign-in?returnTo=%2Fapp%2Fen%2Fhome'],
    ['auth', '/app/es/auth/privacy/settings', '/es/privacy/settings'],
    ['vault', '/app/en/auth/sign-in', '/en/sign-in'],
    ['vault', '/app/en/db-example/vault/', '/en/'],
    ['vault', '/app/es/vault/unlock', '/es/unlock'],
    ['site', '/app/en', `${origins.app}/en/`],
    ['site', '/app/en/home', `${origins.app}/en/home`],
    ['site', '/app/en/auth/sign-in', `${origins.auth}/en/sign-in`],
    ['site', '/app/es/db-example/vault', `${origins.vault}/es/`],
    ['site', '/app/es/db-example', `${origins.vault}/es/db-example`],
    ['site', '/app/en/db-example/cloud/join', `${origins.app}/en/db-example/cloud/join`],
    ['site', '/app/en/security?sample=vault-backup', `${origins.vault}/en/security?sample=vault-backup`],
    ['site', '/app/en/security?tenantId=synthetic', `${origins.vault}/en/security?tenantId=synthetic`],
    ['site', '/app/en/security?sample=other', `${origins.app}/en/security?sample=other`],
    ['site', '/app/en/notifications', `${origins.vault}/en/notifications`],
    ['site', '/app/en//outside.example.test', `${origins.app}/en//outside.example.test`],
  ] as const)('redirects legacy %s documents at %s', async (surface, path, location) => {
    const { request } = fixture();

    for (const method of ['GET', 'HEAD']) {
      await expect(request(surface, path, {}, method)).resolves.toMatchObject({
        status: 302,
        headers: { location, 'cache-control': 'no-store' },
      });
    }
  });

  it.each([
    ['auth', '/en', '/en/sign-in'],
    [
      'app',
      '/es/?next=https://evil.example&next=%2F%2Fevil.example',
      '/es/home?next=https://evil.example&next=%2F%2Fevil.example',
    ],
    ['vault', '/es?next=//evil.example&next=%2f', '/es/?next=//evil.example&next=%2f'],
    ['app', '/app/es//evil.example?next=%2F%2Fevil.example', '/es//evil.example?next=%2F%2Fevil.example'],
  ] as const)('keeps the %s redirect for %s on its configured host', async (surface, path, location) => {
    const { request } = fixture();
    const response = await request(surface, path);

    expect(response).toMatchObject({ status: 302, headers: { location, 'cache-control': 'no-store' } });
    expect(new URL(String(response.headers.location), origins[surface]).origin).toBe(origins[surface]);
  });

  it.each(['/es//evil.example', '/es/%2F%2Fevil.example'])(
    'does not treat %s as a locale entry redirect',
    async (path) => {
      const { request } = fixture();
      const response = await request('app', path);

      expect(response).toMatchObject({ status: 200, body: { origin: origins.app } });
      expect(response.headers.location).toBeUndefined();
    },
  );

  it('requires an exact host, a known locale and a read method for legacy redirects', async () => {
    const { request } = fixture();

    await expect(request('site', '/app/en/home', {}, 'POST')).resolves.toMatchObject({ status: 404 });

    await expect(request('site', '/app/fr/home')).resolves.toMatchObject({ status: 404 });

    await expect(request('unknown', '/app/en/home')).resolves.toMatchObject({ status: 404 });

    await expect(request('app', '/app/en/home', { origin: origins.auth })).resolves.toMatchObject({ status: 403 });
  });

  it.each([
    ['app', '/en/unlock'],
    ['auth', '/en/account'],
    ['vault', '/es/home'],
    ['vault', '/es/security'],
  ] as const)('keeps %s documents on their incoming host at %s', async (surface, path) => {
    const { request } = fixture();

    await expect(request(surface, path, { 'x-fixture-authenticated': 'true' })).resolves.toMatchObject({
      status: 200,
      body: { origin: origins[surface] },
    });
  });

  it('provides SSR without split authentication or inherited security headers', async () => {
    const { request } = fixture({ auth: undefined, helmetMode: 'inherited' });
    const response = await request('app', '/en/account');

    expect(response).toMatchObject({ status: 200, body: { available: false, session: null } });
    expect(response.headers['content-security-policy']).toBeUndefined();
  });

  it('loads a legacy authentication mock without enabling handoff routes', async () => {
    const { request } = fixture({ auth: { middleware: [] } });

    await expect(request('app', '/en/account')).resolves.toMatchObject({ status: 200 });

    await expect(request('auth', '/api/auth/handoff/issue')).resolves.toMatchObject({ status: 404 });

    await expect(request('auth', '/en/reauthenticate')).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.auth}/en/sign-in?returnTo=%2Fsecurity` },
    });
  });

  it('uses the auth host for privileged ceremonies and returns signed-in visitors to allowed paths', async () => {
    const { request } = fixture();
    const authenticated = { 'x-fixture-authenticated': 'true' };

    await expect(request('auth', '/es/reauthenticate?returnTo=%2Fsecurity%2Fpassword')).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.auth}/es/sign-in?returnTo=%2Fsecurity%2Fpassword` },
    });

    await expect(request('auth', '/en/passkeys/enroll', authenticated)).resolves.toMatchObject({
      status: 200,
    });

    await expect(request('auth', '/en/sign-in', authenticated)).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.app}/en/home` },
    });

    await expect(
      request('auth', '/en/sign-in?returnTo=%2Fapp%2Fen%2Fdb-example%2Fvault', authenticated),
    ).resolves.toMatchObject({
      status: 302,
      headers: { location: origins.vault + target },
    });
  });

  it('keeps native confirmation and its query on the auth host during sign-in', async () => {
    const { request } = fixture();
    const path =
      '/native/sign-in?app=desktop&redirect=dev.example.desktop%3A%2Fauth%2Freturn&challenge=synthetic&state=synthetic';

    await expect(
      request('auth', `/es/sign-in?${new URLSearchParams({ returnTo: path })}`, { 'x-fixture-authenticated': 'true' }),
    ).resolves.toMatchObject({ status: 302, headers: { location: `${origins.auth}/es${path}` } });
  });

  it('returns a signed-in visitor to a vault security review with a relative target', async () => {
    const { request } = fixture();
    const id = '11111111-1111-4111-8111-111111111111';
    const review = `/security?sample=vault-backup&tenantId=${id}&scopeId=${id}&objectId=${id}`;
    const query = new URLSearchParams({ returnTo: review });

    await expect(request('auth', `/es/sign-in?${query}`, { 'x-fixture-authenticated': 'true' })).resolves.toMatchObject(
      {
        status: 302,
        headers: { location: `${origins.vault}/es${review}` },
      },
    );
  });

  it('continues sign-in to the vault notifications page', async () => {
    const { request } = fixture();
    const path = '/es/notifications';
    const pending = await request('vault', path);

    expect(pending.status).toBe(303);

    const issue = new URL(String(pending.headers.location));

    expect(issue.origin).toBe(origins.auth);
    expect(issue.searchParams.get('target')).toBe(path);

    await expect(
      request('auth', '/es/sign-in?returnTo=%2Fnotifications', { 'x-fixture-authenticated': 'true' }),
    ).resolves.toMatchObject({ status: 302, headers: { location: origins.vault + path } });

    await expect(request('vault', path, { 'x-fixture-authenticated': 'true' })).resolves.toMatchObject({ status: 200 });
  });
});

describe('browser handoff redirects', () => {
  it('sets a scoped proof on the destination and transfers an issued code without the session cookie', async () => {
    const { request, issue, exchange } = fixture();
    const initial = await request('vault', target);
    const location = new URL(initial.headers.location as string);
    const cookie = String(initial.headers['set-cookie']);

    expect(initial.status).toBe(303);
    expect(location.origin + location.pathname).toBe(`${origins.auth}/api/auth/handoff/issue`);
    expect(location.searchParams.get('target')).toBe(target);
    expect(cookie).toContain(`__Host-visomi.handoff.${location.searchParams.get('challenge')}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Max-Age=60');
    expect(cookie).not.toContain('Domain');

    const issuePath = `/api/auth/handoff/issue?${new URLSearchParams({ target: '/app/en/db-example/vault', challenge })}`;

    await expect(request('auth', issuePath)).resolves.toMatchObject({
      status: 303,
      headers: { location: `${origins.auth}/en/sign-in?returnTo=%2F` },
    });

    const issued = await request('auth', issuePath, { 'x-fixture-authenticated': 'true' });

    expect(issued.status).toBe(303);
    expect(issued.headers['set-cookie']).toBeUndefined();
    expect(issued.headers['referrer-policy']).toBe('no-referrer');
    expect(issue).toHaveBeenCalledExactlyOnceWith(expect.any(Object), challenge, origins.vault, target);

    const callback = new URL(issued.headers.location as string);
    const received = await request('vault', callback.pathname + callback.search, {
      cookie: `unrelated=synthetic; ${proofName}=${proof}`,
    });

    expect(received).toMatchObject({ status: 303, headers: { location: origins.vault + target } });
    expect(String(received.headers['set-cookie'])).toContain(proofName);
    expect(exchange).toHaveBeenCalledExactlyOnceWith(
      expect.any(Object),
      expect.any(Object),
      code,
      proof,
      origins.vault,
    );
  });

  it('requires a valid allowlisted target, code and browser proof', async () => {
    const { request, issue, exchange } = fixture();
    const invalidRequests = [
      ['auth', `/api/auth/handoff/issue?target=https://other.example.test&challenge=${challenge}`, {}],
      ['auth', `/api/auth/handoff/issue?target=${target}&challenge=bad`, {}],
      ['app', `/api/auth/handoff/exchange?challenge=${challenge}`, {}],
      ['vault', `/api/auth/handoff/exchange?code=${code}&challenge=bad`, {}],
      ['vault', `/api/auth/handoff/exchange?code=${code}&challenge=${challenge}`, { cookie: 'unrelated=synthetic' }],
      ['vault', `/api/auth/handoff/exchange?code=${code}&challenge=${challenge}`, {}],
    ] as const;

    for (const [surface, path, headers] of invalidRequests) {
      await expect(request(surface, path, headers)).resolves.toMatchObject({ status: 403 });
    }
    expect(issue).not.toHaveBeenCalled();
    expect(exchange).not.toHaveBeenCalled();
  });

  it('rejects an exchanged target outside the continuation allowlist', async () => {
    const { request, exchange } = fixture();

    exchange.mockResolvedValue('https://outside.example.test');

    await expect(
      request('vault', `/api/auth/handoff/exchange?code=${code}&challenge=${challenge}`, {
        cookie: `${proofName}=${proof}`,
      }),
    ).resolves.toMatchObject({ status: 403 });
  });

  it('starts an explicit handoff only for an allowlisted document on the requested surface', async () => {
    const { request } = fixture();
    const join = '/session/start?target=/app/en/db-example/cloud/join';

    await expect(request('app', join)).resolves.toMatchObject({ status: 303 });

    await expect(request('vault', join)).resolves.toMatchObject({ status: 403 });

    await expect(request('app', '/session/start?target=/en/unknown')).resolves.toMatchObject({ status: 403 });
  });

  it('uses localhost-compatible proof cookies and scoped middleware', async () => {
    const local = {
      mode: 'split' as const,
      site: 'http://site.stack.localhost:47800',
      auth: 'http://auth.stack.localhost:47800',
      app: 'http://app.stack.localhost:47800',
      vault: 'http://vault.stack.localhost:47800',
    };
    const scoped = vi.fn<RequestHandler>((_request, _response, next) => next());
    const setup = fixture();
    const { request } = fixture({
      origins: local,
      auth: { ...setup.auth, surfaces: { app: [scoped], vault: [scoped], auth: [scoped] } },
    });
    const response = await request('app', '/en/account');

    expect(String(response.headers['set-cookie'])).toMatch(/^visomi\.handoff\./);
    expect(scoped).toHaveBeenCalledOnce();
  });
});
