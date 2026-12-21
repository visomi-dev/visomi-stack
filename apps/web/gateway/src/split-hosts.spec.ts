import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import { initializeObservability } from '@visomi-stack/web-backend-shared';
import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule, EmbeddedAuthentication } from './api-module';
import { createGatewayApp } from './app';
import type { ApplicationModule, AuthSnapshot } from './application-module';
import type { WebOrigins } from './web-origins';

const origins = {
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
const target = '/app/en/db-example/vault';
const proof = 'V'.repeat(43);
const challenge = createHash('sha256').update(proof).digest('base64url');
const code = 'C'.repeat(43);
const proofName = `__Host-visomi.handoff.${challenge}`;

function fixture(options: Partial<Parameters<typeof createGatewayApp>[0]> = {}) {
  const issue = vi.fn().mockResolvedValue(code);
  const exchange = vi.fn().mockResolvedValue(target);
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
        if (incoming.path.startsWith('/app/')) {
          response.json(authContext?.(incoming));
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
    surface: keyof WebOrigins | 'unknown' | 'probe',
    path: string,
    headers: Record<string, string> = {},
    method?: string,
  ) {
    const special = { unknown: 'unknown.example.test', probe: 'healthcheck.railway.app' };
    const host =
      surface === 'unknown' || surface === 'probe'
        ? special[surface]
        : new URL((options.origins ?? origins)[surface]).host;
    const received = vi.fn<(value: ReturnType<ServerResponse['getHeaders']>) => void>();
    const result = await dispatch(app, path, received, { host, ...headers }, method);

    return { ...result, headers: received.mock.calls[0][0] };
  }

  return { request, issue, exchange, api, restore, auth };
}

describe('split gateway', () => {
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

    await expect(request('auth', '/')).resolves.toMatchObject({ status: 302, headers: { location: '/app/en/' } });

    await expect(request('auth', '/app/en')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/app/en/auth/sign-in' },
    });

    await expect(request('vault', '/app/es/')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/app/es/db-example/vault' },
    });

    await expect(request('app', '/app/en/')).resolves.toMatchObject({
      status: 302,
      headers: { location: '/app/en/home' },
    });

    await expect(request('app', '/app/en/security/google')).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.auth}/app/en/auth/google/manage` },
    });

    await expect(request('app', target)).resolves.toMatchObject({
      status: 302,
      headers: { location: origins.vault + target },
    });

    await expect(request('app', '/app/en/main.js')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/absent')).resolves.toMatchObject({ status: 404 });

    expect(restore).not.toHaveBeenCalled();

    await expect(request('app', '/app/en/db-example/cloud/join')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/app/en/missing')).resolves.toMatchObject({ status: 200 });

    await expect(request('app', '/app/en/home', { 'x-fixture-authenticated': 'true' })).resolves.toMatchObject({
      status: 200,
      body: { session: full },
    });
  });

  it('provides SSR without split authentication or inherited security headers', async () => {
    const { request } = fixture({ auth: undefined, helmetMode: 'inherited' });
    const response = await request('app', '/app/en/account');

    expect(response).toMatchObject({ status: 200, body: { available: false, session: null } });
    expect(response.headers['content-security-policy']).toBeUndefined();
  });

  it('loads a legacy authentication mock without enabling handoff routes', async () => {
    const { request } = fixture({ auth: { middleware: [] } });

    await expect(request('app', '/app/en/account')).resolves.toMatchObject({ status: 200 });

    await expect(request('auth', '/api/auth/handoff/issue')).resolves.toMatchObject({ status: 404 });

    await expect(request('auth', '/app/en/auth/reauthenticate')).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.auth}/app/en/auth/sign-in?returnTo=%2Fsecurity` },
    });
  });

  it('uses the auth host for privileged ceremonies and returns signed-in visitors to allowed paths', async () => {
    const { request } = fixture();
    const authenticated = { 'x-fixture-authenticated': 'true' };

    await expect(request('auth', '/app/es/auth/reauthenticate?returnTo=%2Fsecurity%2Fpassword')).resolves.toMatchObject(
      {
        status: 302,
        headers: { location: `${origins.auth}/app/es/auth/sign-in?returnTo=%2Fsecurity%2Fpassword` },
      },
    );

    await expect(request('auth', '/app/en/auth/passkeys/enroll', authenticated)).resolves.toMatchObject({
      status: 200,
    });

    await expect(request('auth', '/app/en/auth/sign-in', authenticated)).resolves.toMatchObject({
      status: 302,
      headers: { location: `${origins.app}/app/en/home` },
    });

    await expect(
      request('auth', '/app/en/auth/sign-in?returnTo=%2Fdb-example%2Fvault', authenticated),
    ).resolves.toMatchObject({
      status: 302,
      headers: { location: origins.vault + target },
    });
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

    const issuePath = `/api/auth/handoff/issue?${new URLSearchParams({ target, challenge })}`;

    await expect(request('auth', issuePath)).resolves.toMatchObject({
      status: 303,
      headers: { location: `${origins.auth}/app/en/auth/sign-in?returnTo=%2Fdb-example%2Fvault` },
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

  it('starts an explicit handoff only for an allowlisted document on the requested surface', async () => {
    const { request } = fixture();
    const join = '/session/start?target=/app/en/db-example/cloud/join';

    await expect(request('app', join)).resolves.toMatchObject({ status: 303 });

    await expect(request('vault', join)).resolves.toMatchObject({ status: 403 });

    await expect(request('app', '/session/start?target=/app/en/unknown')).resolves.toMatchObject({ status: 403 });
  });

  it('uses localhost-compatible proof cookies and scoped middleware', async () => {
    const local = {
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
    const response = await request('app', '/app/en/account');

    expect(String(response.headers['set-cookie'])).toMatch(/^visomi\.handoff\./);
    expect(scoped).toHaveBeenCalledOnce();
  });
});
