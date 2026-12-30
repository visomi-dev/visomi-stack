import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';

import type * as BackendWeb from '@visomi-stack/web-backend-shared';
import type { Observability } from '@visomi-stack/web-backend-shared';
import {
  currentObservability,
  HttpError,
  httpErrorHandler,
  httpObservability,
  httpOperationFor,
  setHttpOperation,
} from '@visomi-stack/web-backend-shared';
import type { Request, Response } from 'express';
import express, { Router } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AuthRouter from './auth/router';
import { authConfig, createApp } from './app';
import { createAuthRouter } from './auth/router';
import type { AuthRuntime } from './auth/runtime';
import { rateLimit } from './auth/shared/security';

vi.mock('@visomi-stack/web-backend-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof BackendWeb>();

  return {
    ...actual,
    currentObservability: vi.fn(),
    httpOperationFor: vi.fn(actual.httpOperationFor),
    setHttpOperation: vi.fn(actual.setHttpOperation),
    httpObservability: vi.fn(() => (_request: unknown, _response: unknown, next: () => void) => next()),
  };
});

vi.mock('./auth/router', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthRouter>();

  return { ...actual, createAuthRouter: vi.fn(() => Router()) };
});

function dispatch(
  app: ReturnType<typeof express>,
  url: string,
  inspectHeaders?: (headers: ReturnType<ServerResponse['getHeaders']>) => void,
  method = 'GET',
) {
  const request = new IncomingMessage(new Socket());
  const response = new ServerResponse(request);

  request.method = method;
  request.url = url;

  return new Promise<{ status: number; body: unknown; poweredBy: unknown }>((resolve, reject) => {
    vi.spyOn(response, 'end').mockImplementation((chunk?: unknown) => {
      inspectHeaders?.(response.getHeaders());
      resolve({
        status: response.statusCode,
        body: chunk ? JSON.parse(String(chunk)) : undefined,
        poweredBy: response.getHeader('x-powered-by'),
      });

      return response;
    });
    app(request as Request, response as Response, reject);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(currentObservability).mockReturnValue(undefined);
});

const allow = (_request: Request, _response: Response, next: () => void) => next();

describe('API composition', () => {
  it.each([
    { mode: 'single', options: { singleOrigin: true } as const, separate: true, rpId: 'auth.example.test' },
    {
      mode: 'split',
      options: { destinations: { app: 'https://app.example.test', vault: 'https://vault.example.test' } },
      separate: true,
      rpId: 'vault.example.test',
    },
    { mode: 'standalone', options: {}, separate: false, rpId: 'auth.example.test' },
  ])('keeps the vault data budget scoped to the $mode router', async ({ options, separate, rpId }) => {
    const config = authConfig({
      origin: 'https://auth.example.test',
      rpId: 'auth.example.test',
      secret: 'synthetic-session-secret-with-32-bytes',
      ...options,
    });
    const hits = new Map<string, number>();
    const increment = vi.fn(async (key: string) => {
      const totalHits = (hits.get(key) ?? 0) + 1;

      hits.set(key, totalHits);

      return { totalHits };
    });
    const auth = {
      config,
      database: {},
      middleware: [allow],
      requireInitialized: allow,
      requireVerifiedSession: allow,
      requestLimits: { increment, decrement: vi.fn(), resetKey: vi.fn() },
    } as unknown as AuthRuntime;

    vi.mocked(createAuthRouter).mockReturnValueOnce(
      rateLimit(auth.requestLimits, config).get('/session', (_request, response) => response.json({})),
    );
    const app = createApp({ auth });
    const vaultPolicy = '/example/vault/policy';

    await expect(dispatch(app, '/auth/session')).resolves.toMatchObject({ status: 200 });

    const [addressKey] = increment.mock.calls[0];

    await expect(dispatch(app, vaultPolicy)).resolves.toMatchObject({ status: 200, body: { rpId } });

    hits.set(addressKey, 60);
    const limited = { status: 429, body: { error: 'rate_limited' } };

    await expect(dispatch(app, '/auth/session')).resolves.toMatchObject(limited);

    await expect(dispatch(app, '/example/cloud/policy')).resolves.toMatchObject(limited);

    await expect(dispatch(app, vaultPolicy)).resolves.toMatchObject(separate ? { status: 200 } : limited);

    expect(hits.get('global')).toBe(separate ? 3 : 2);
  });

  it.each(['/example/vault/policy', '/example/cloud/policy'])(
    'leaves %s absent when authentication is unconfigured',
    async (path) => {
      const response = await dispatch(createApp({ exampleHarness: true }), path);

      expect(response).toEqual({ status: 404, body: { error: 'not_found' }, poweredBy: undefined });
    },
  );
  it.each([
    ['/', 200, { message: 'Hello API' }],
    ['/missing', 404, { error: 'not_found' }],
  ])('responds to %s without initializing telemetry or opening a port', async (url, status, body) => {
    const result = await dispatch(createApp(), url);

    expect(result).toEqual({ status, body, poweredBy: undefined });
    expect(httpObservability).not.toHaveBeenCalled();
  });

  it('uses explicitly supplied observability ahead of the current process runtime', () => {
    const supplied = {} as Observability;
    const current = {} as Observability;

    vi.mocked(currentObservability).mockReturnValue(current);
    createApp({ observability: supplied });
    expect(httpObservability).toHaveBeenCalledExactlyOnceWith(supplied);
    expect(currentObservability).not.toHaveBeenCalled();
  });

  it('keeps the single-origin Google callback and explicitly private requests out of telemetry', async () => {
    const auth = {
      config: authConfig({
        origin: 'https://site.example.test',
        rpId: 'site.example.test',
        secret: 'synthetic-session-secret-with-32-bytes',
        singleOrigin: true,
      }),
      middleware: [allow],
      requireInitialized: allow,
      requireVerifiedSession: allow,
      database: {},
    } as unknown as AuthRuntime;
    const observed = vi.fn(allow);
    const observeRequest = vi.fn((request: Request) => request.path !== '/example/vault/policy');
    const headers = vi.fn();

    vi.mocked(httpObservability).mockReturnValueOnce(observed);
    vi.mocked(createAuthRouter).mockReturnValueOnce(
      Router().get('/google/callback', (_request, response) => response.json({ handled: true })),
    );
    const app = createApp({ auth, observability: {} as Observability, observeRequest });

    await expect(dispatch(app, '/auth/google/callback?code=synthetic', headers)).resolves.toMatchObject({
      status: 200,
      body: { handled: true },
    });

    expect(headers).toHaveBeenCalledWith(
      expect.objectContaining({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }),
    );
    expect(observeRequest).not.toHaveBeenCalled();

    await expect(dispatch(app, '/notifications/push?synthetic=private')).resolves.toMatchObject({ status: 401 });

    expect(observeRequest).not.toHaveBeenCalled();
    expect(observed).not.toHaveBeenCalled();
    expect(setHttpOperation).not.toHaveBeenCalled();

    await expect(dispatch(app, '/example/vault/policy')).resolves.toMatchObject({ status: 200 });

    expect(observeRequest).toHaveBeenCalledOnce();
    expect(observed).not.toHaveBeenCalled();
    expect(setHttpOperation).not.toHaveBeenCalled();

    await expect(dispatch(app, '/')).resolves.toMatchObject({ status: 200 });

    expect(observed).toHaveBeenCalledOnce();
    expect(setHttpOperation).toHaveBeenLastCalledWith(expect.anything(), 'api.home');
  });

  it('keeps vault API requests outside the shared observability runtime', async () => {
    vi.mocked(currentObservability).mockReturnValue({} as Observability);

    await expect(dispatch(createApp({ observability: false }), '/')).resolves.toMatchObject({ status: 200 });

    expect(currentObservability).not.toHaveBeenCalled();
    expect(httpObservability).not.toHaveBeenCalled();
  });

  it('composes with an existing process runtime when none is supplied', () => {
    const current = {} as Observability;

    vi.mocked(currentObservability).mockReturnValue(current);
    createApp();
    expect(httpObservability).toHaveBeenCalledExactlyOnceWith(current);
  });
  it.each([undefined, 'managed', 'inherited'] as const)(
    'respects explicit middleware ownership for %s',
    async (authMode) => {
      const installed = vi.fn((_request, _response, next) => next());
      const requireInitialized = vi.fn((_request, _response, next) => next());
      const auth = {
        middleware: [installed],
        requireInitialized,
        requireVerifiedSession: requireInitialized,
        config: {},
        passkeys: {},
        database: {},
      } as unknown as AuthRuntime;
      const result = await dispatch(createApp({ auth, authMode }), '/');

      expect(result.status).toBe(200);
      expect(createAuthRouter).toHaveBeenCalledExactlyOnceWith(auth);
      expect(installed).toHaveBeenCalledTimes(authMode === 'inherited' ? 0 : 1);
    },
  );

  it('uses destination middleware and rejects a split surface with no scoped authentication', async () => {
    const scoped = vi.fn((_request, _response, next) => next());
    const legacy = vi.fn((_request, _response, next) => next());
    const auth = {
      middleware: [legacy],
      surfaces: { vault: [scoped] },
      requireInitialized: allow,
      requireVerifiedSession: legacy,
      config: {},
      passkeys: {},
      database: {},
    } as unknown as AuthRuntime;

    await expect(dispatch(createApp({ auth, surface: 'vault' }), '/')).resolves.toMatchObject({ status: 200 });

    await expect(dispatch(createApp({ auth, surface: 'app' }), '/')).resolves.toMatchObject({
      status: 503,
      body: { error: 'authentication_unavailable' },
    });

    expect(scoped).toHaveBeenCalledOnce();
    expect(legacy).not.toHaveBeenCalled();
  });

  it('fails closed for unconfigured authentication without constructing a database', async () => {
    const result = await dispatch(createApp(), '/auth/session');

    expect(result).toEqual({ status: 503, body: { error: 'authentication_unavailable' }, poweredBy: undefined });
  });

  it('serves a private push-unavailable response when authentication is unconfigured', async () => {
    const app = createApp({ push: {} });
    const headers = vi.fn();

    await expect(dispatch(app, '/notifications/push', headers)).resolves.toMatchObject({
      status: 503,
      body: { error: 'push_unavailable' },
    });

    expect(headers).toHaveBeenCalledWith(expect.objectContaining({ 'cache-control': 'private, no-store' }));
    expect(app.webPushEnabled).toBe(false);
  });

  it('trusts forwarded headers only for explicitly configured proxy addresses', () => {
    expect(createApp().get('trust proxy')).toBe(false);
    expect(createApp({ trustProxy: ['127.0.0.1'] }).get('trust proxy')).toEqual(['127.0.0.1']);
  });

  it.each([undefined, 'managed', 'inherited'] as const)(
    'keeps response ownership explicit for errorMode %s independently of authMode',
    async (errorMode) => {
      const parent = express();
      const errors = vi.fn((error, request, response, next) => httpErrorHandler(error, request, response, next));

      parent.use('/api', createApp({ authMode: 'inherited', errorMode }));
      parent.use(errors);
      const result = await dispatch(parent, '/api/auth/session');

      expect(result.status).toBe(503);
      expect(result.body).toEqual({ error: 'authentication_unavailable' });
      expect(errors).toHaveBeenCalledTimes(errorMode === 'inherited' ? 1 : 0);

      if (errorMode === 'inherited') {
        expect(HttpError.is(errors.mock.calls[0][0])).toBe(true);
      }
    },
  );

  it.each([undefined, 'managed', 'inherited'] as const)(
    'installs Helmet only for managed ownership, helmetMode %s',
    async (helmetMode) => {
      const parent = express();
      const inspect = vi.fn();

      parent.use((_request, response, next) => {
        response.setHeader('Content-Security-Policy', "default-src 'none'");
        next();
      });
      parent.use(createApp({ helmetMode }));
      const result = await dispatch(parent, '/', inspect);
      const headers = inspect.mock.calls[0][0];

      expect(result.status).toBe(200);

      if (helmetMode === 'inherited') {
        expect(headers['content-security-policy']).toBe("default-src 'none'");
        expect(headers['x-content-type-options']).toBeUndefined();
      } else {
        expect(headers['content-security-policy']).toContain("script-src 'self'");
        expect(headers['x-content-type-options']).toBe('nosniff');
      }
    },
  );
});

it('sets reviewed operations for matched methods and templates before authentication', async () => {
  const marker = 'SYNTHETIC_PRIVATE_PATH';
  const auth = {
    middleware: [(_req: Request, res: Response) => res.status(401).json({ error: 'authentication_required' })],
    config: {},
    database: {},
    requireInitialized: vi.fn(),
    requireVerifiedSession: vi.fn(),
  } as unknown as AuthRuntime;
  const app = createApp({ auth, observability: {} as Observability });

  for (const [method, path, operation] of [
    ['HEAD', '/auth/session', 'auth.session.read'],
    ['PATCH', `/auth/passkeys/${marker}?value=${marker}`, 'auth.passkeys.rename'],
    ['POST', `/example/vault/tenants/${marker}/scopes/${marker}/domains/${marker}/sync/push`, 'vault.sync.push'],
    ['GET', `/admin/observability/example?value=${marker}`, 'observability.example'],
    ['GET', '/admin/observability', 'observability.snapshot'],
    ['GET', '/example/cloud/policy', 'cloud.policy.read'],
    ['GET', '/openapi.json', 'api.openapi'],
    ['GET', '/', 'api.home'],
  ]) {
    const result = await dispatch(app, path, undefined, method);

    expect(result.status).toBe(401);
    expect(setHttpOperation).toHaveBeenLastCalledWith(expect.anything(), operation);
  }

  const unmatched = await dispatch(app, '/auth/session', undefined, 'POST');

  expect(unmatched.status).toBe(401);
  expect(setHttpOperation).toHaveBeenLastCalledWith(expect.anything(), 'api.unmatched');
});

it('uses a generic operation when the registered label is unavailable', async () => {
  vi.mocked(httpOperationFor).mockReturnValueOnce(undefined);
  const app = createApp({ observability: {} as Observability });

  const result = await dispatch(app, '/');

  expect(result.status).toBe(200);
  expect(setHttpOperation).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'api.unmatched');
});
