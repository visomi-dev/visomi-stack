import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { syntheticJaegerTrace, syntheticFailureTraceId, syntheticTraceMarker } from '@visomi-stack/dev-testing';

import { createApp } from '../../src/app';

import { authenticationFixture } from './support/auth';

const path = '/admin/observability';
const authorization = `Basic ${Buffer.from('synthetic:query').toString('base64')}`;

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

describe('owner observability dashboard', () => {
  beforeAll(() => {
    vi.stubEnv('JAEGER_QUERY_URL', '');
    vi.stubEnv('JAEGER_QUERY_USERNAME', '');
    vi.stubEnv('JAEGER_QUERY_PASSWORD', '');
  });

  const auth = authenticationFixture();
  const requests: { url: URL; authorization?: string }[] = [];
  let mode: 'data' | 'empty' | 'error' | 'partial' | 'oversize' = 'data';
  let jaeger: Server;
  let api: Server;
  let origin: string;

  beforeAll(async () => {
    jaeger = createServer((request, response) => {
      const url = new URL(request.url!, 'http://127.0.0.1');

      requests.push({ url, authorization: request.headers.authorization });

      if (mode === 'error') {
        response.writeHead(500).end(syntheticTraceMarker);

        return;
      }

      const operation = url.searchParams.get('query.operationName')!;

      if (mode === 'empty' || !['http.request', 'frontend.flow'].includes(operation)) {
        response.writeHead(404).end(JSON.stringify({ error: { message: 'No traces found' } }));

        return;
      }

      const end = Date.parse(url.searchParams.get('query.startTimeMax')!);
      const envelope = JSON.stringify(syntheticJaegerTrace(operation, end - 1_000));

      if (mode === 'oversize') {
        response.end(' '.repeat(2 * 1024 * 1024 + 1));

        return;
      }

      response.end(mode === 'partial' ? `${envelope}\n{"error":{"message":"${syntheticTraceMarker}"}}` : envelope);
    });
    const queryOrigin = await listen(jaeger);

    vi.stubEnv('JAEGER_QUERY_URL', queryOrigin);
    vi.stubEnv('JAEGER_QUERY_USERNAME', 'synthetic');
    vi.stubEnv('JAEGER_QUERY_PASSWORD', 'query');

    api = createServer(createApp({ auth: auth.runtime }));
    const apiOrigin = await listen(api);

    origin = apiOrigin;

    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();

    await Promise.all(
      [api, jaeger].filter(Boolean).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });

  it('requires a current admin role and gates the example with the same policy', async () => {
    mode = 'data';
    requests.length = 0;
    const { browser, userId } = await auth.signup();

    const anonymous = await fetch(`${origin}${path}`);
    const denied = await fetch(`${origin}${path}`, { headers: { cookie: browser.cookie } });
    const exampleDenied = await fetch(`${origin}${path}/example`, { headers: { cookie: browser.cookie } });

    expect(anonymous.status).toBe(401);
    expect(denied.status).toBe(403);
    expect(exampleDenied.status).toBe(403);
    expect([anonymous, denied, exampleDenied].map(({ headers }) => headers.get('cache-control'))).toEqual(
      Array(3).fill('private, no-store'),
    );
    expect(requests).toHaveLength(0);

    await auth.pool.query("UPDATE auth_users SET role = 'admin' WHERE id = $1", [userId]);

    const elevated = await browser.call('GET', '/session');

    expect(elevated.data.user).toMatchObject({ role: 'admin' });

    const headers = { cookie: browser.cookie };
    const response = await fetch(`${origin}${path}?window=6h&feature=observability&operation=observability.example`, {
      headers,
    });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(body).not.toContain(syntheticTraceMarker);
    expect(JSON.parse(body)).toMatchObject({
      state: 'ready',
      limited: false,
      backend: {
        groups: [
          { name: 'observability.example', feature: 'observability', count: 2, failureRate: 0.5, p50: 20, p95: 100 },
        ],
        operations: ['observability.example'],
        series: [
          {
            feature: 'observability',
            buckets: expect.arrayContaining([expect.objectContaining({ count: 2, failed: 1, p50: 20, p95: 100 })]),
          },
        ],
        failures: [
          {
            key: 'operation observability.example rejected',
            feature: 'observability',
            name: 'observability.example',
            category: 'rejected',
            count: 1,
            traceId: syntheticFailureTraceId,
            at: expect.any(Number),
          },
        ],
      },
      usage: {
        groups: [
          { name: 'telemetry_example', feature: 'observability', count: 2, failureRate: 0.5, p50: 121, p95: 121 },
        ],
      },
    });
    expect(requests).toHaveLength(7);

    for (const request of requests) {
      expect(request.authorization).toBe(authorization);
      expect(request.url.pathname).toBe('/api/v3/traces');
      const params = request.url.searchParams;

      expect(params.get('query.serviceName')).toBe(
        params.get('query.operationName') === 'job.execute' ? 'worker' : 'web-gateway',
      );
      expect(params.get('query.searchDepth')).toBe('100');
      expect(params.get('query.rawTraces')).toBe('true');
      expect(Date.parse(params.get('query.startTimeMax')!) - Date.parse(params.get('query.startTimeMin')!)).toBe(
        21_600_000,
      );
    }

    for (const query of [
      'window=49h',
      'window=1h&window=6h',
      'feature=unknown',
      'operation=observability.example',
      'feature=auth&operation=observability.example',
      'feature=observability&operation=unregistered',
      'start=1900&limit=999999&service=private',
    ]) {
      const invalid = await fetch(`${origin}${path}?${query}`, { headers });

      expect(invalid.status).toBe(400);
      expect(invalid.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(requests).toHaveLength(7);

    const example = await fetch(`${origin}${path}/example`, { headers });

    expect(example.status).toBe(204);

    await auth.pool.query("UPDATE auth_users SET role = 'user' WHERE id = $1", [userId]);

    const revoked = await fetch(`${origin}${path}`, { headers });

    expect(revoked.status).toBe(403);
    expect(requests).toHaveLength(7);

    const regular = await browser.call('GET', '/session');

    expect(regular.data.user).not.toHaveProperty('role');
  });

  it('distinguishes disabled, empty and failed queries without exposing upstream details', async () => {
    const { browser, userId } = await auth.signup();

    await auth.pool.query("UPDATE auth_users SET role = 'admin' WHERE id = $1", [userId]);

    const headers = { cookie: browser.cookie };
    const disabled = await fetch(`${auth.origin}${path}`, { headers });
    const disabledBody: unknown = await disabled.json();

    expect(disabled.status).toBe(200);
    expect(disabled.headers.get('cache-control')).toBe('private, no-store');
    expect(disabledBody).toEqual({ state: 'disabled' });

    mode = 'empty';
    const empty = await fetch(`${origin}${path}`, { headers });
    const emptyBody: unknown = await empty.json();

    expect(empty.status).toBe(200);
    expect(emptyBody).toEqual({
      state: 'ready',
      limited: false,
      backend: { groups: [], failures: [], series: [], operations: [] },
      usage: { groups: [], failures: [] },
    });

    for (const failureMode of ['error', 'partial', 'oversize'] as const) {
      mode = failureMode;
      const failure = await fetch(`${origin}${path}`, { headers });
      const failureBody: unknown = await failure.json();

      expect(failure.status).toBe(502);
      expect(failure.headers.get('cache-control')).toBe('private, no-store');
      expect(failureBody).toEqual({ state: 'query_error' });
    }
  });
});
