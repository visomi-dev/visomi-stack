import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createDatabase } from '@visomi-stack/backend-db';
import { authenticator, startHttpChild } from '@visomi-stack/dev-testing';
import { runTestCompose, testPostgres } from '@visomi-stack/dev-testing/postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadApi } from '../../src/api-module';
import { loadSite } from '../../src/site-module';

const execute = promisify(execFile);
const root = resolvePath(import.meta.dirname, '../../../../..');
const output = join(root, 'dist/apps/web/gateway');
let directory: string;
let postgres: Awaited<ReturnType<typeof testPostgres>>;
let probe: ReturnType<typeof createDatabase>;
let smtpPort: number;

beforeAll(async () => {
  await mkdir(join(root, 'tmp/api-e2e'), { recursive: true });

  const temporary = await mkdtemp(join(root, 'tmp/api-e2e/gateway-'));
  const cluster = await testPostgres(join(temporary, 'postgres.json'));

  directory = temporary;
  postgres = cluster;
  probe = createDatabase(postgres.url);

  await runTestCompose(postgres.compose, ['up', '-d', 'auth-ui-fixtures']);

  const { stdout } = await runTestCompose(postgres.compose, ['port', 'auth-ui-fixtures', '2525']);
  const port = /^(?:127\.0\.0\.1:)?(\d+)$/.exec(stdout.trim());

  if (!port) {
    throw new Error('synthetic_mail_port_unavailable');
  }

  smtpPort = Number(port[1]);
}, 120000);

afterAll(async () => {
  await probe?.close();

  await postgres?.stop();

  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
}, 120000);

type GatewayRequest = { method?: string; body?: string; headers?: Record<string, string> };

function requestGateway(url: URL, host: string, options?: GatewayRequest): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = nodeRequest(
      url,
      {
        method: options?.method,
        headers: { ...options?.headers, host },
        signal: AbortSignal.timeout(5000),
      },
      (incoming) => {
        const headers = new Headers();
        const chunks: Buffer[] = [];

        for (const [name, values] of Object.entries(incoming.headersDistinct)) {
          values?.forEach((value) => headers.append(name, value));
        }

        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.once('error', reject);
        incoming.once('end', () => {
          const status = incoming.statusCode!;
          const body = [204, 205, 304].includes(status) ? null : new Uint8Array(Buffer.concat(chunks));

          resolve(new Response(body, { status, headers }));
        });
      },
    );

    request.once('error', reject);
    request.end(options?.body);
  });
}

async function launch(databaseUrl?: string, trustProxy?: string, secure = false, appOrigin?: string) {
  const authOrigin = secure ? 'https://127.0.0.1' : 'http://127.0.0.1';
  const gateway = await startHttpChild([join(output, 'main.js')], {
    cwd: directory,
    env: {
      NODE_ENV: 'test',
      ...(appOrigin
        ? {
            SITE_ORIGIN: 'http://site.stack.localhost',
            AUTH_ORIGIN: 'http://auth.stack.localhost',
            APP_ORIGIN: appOrigin,
            VAULT_ORIGIN: 'http://vault.stack.localhost',
          }
        : { SITE_ORIGIN: authOrigin }),
      ...(trustProxy ? { AUTH_TRUST_PROXY: trustProxy } : {}),
      ...(databaseUrl
        ? {
            SMTP_HOST: '127.0.0.1',
            SMTP_PORT: String(smtpPort),
            SMTP_FROM: 'auth@example.test',
            SMTP_ALLOW_INSECURE_LOCAL: 'true',
            DATABASE_URL: databaseUrl,
            AUTH_RP_ID: '127.0.0.1',
            SESSION_SECRET: 'synthetic-gateway-session-secret-32-bytes',
          }
        : {}),
    },
  });

  return {
    url: gateway.origin,
    authOrigin,
    fetch: (path: string, init?: GatewayRequest) =>
      requestGateway(new URL(path, gateway.origin), new URL(authOrigin).host, init),
    cleanup: gateway.cleanup,
    async stop(signal: NodeJS.Signals) {
      gateway.child.kill(signal);
      const [code] = await gateway.closed;

      return {
        code,
        diagnostics: gateway.stderr,
        events: gateway.stdout
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      };
    },
  };
}

describe('compiled ESM gateway and embedded API', () => {
  it('loads the compiled Astro handler and resolves its public assets without listening', async () => {
    const site = await loadSite(pathToFileURL(join(root, 'dist/apps/web/site/server/entry.mjs')));

    expect(site.handler).toBeTypeOf('function');
    expect(site.clientDirectory).toBe(join(root, 'dist/apps/web/site/client/'));
    const script = `
      import net from 'node:net';
      net.Server.prototype.listen = () => { throw new Error('unexpected listener'); };
      net.Socket.prototype.connect = () => { throw new Error('unexpected connection'); };
      const rejections = process.listenerCount('unhandledRejection');
      const site = await import(${JSON.stringify(pathToFileURL(join(root, 'dist/apps/web/site/server/entry.mjs')).href)});
      console.log(JSON.stringify({ handler: typeof site.handler,
        rejectionListeners: process.listenerCount('unhandledRejection') - rejections }));
    `;
    const result = await execute(process.execPath, ['--input-type=module', '-e', script], {
      cwd: directory,
      timeout: 5000,
    });

    expect(JSON.parse(result.stdout)).toEqual({ handler: 'function', rejectionListeners: 0 });
  });
  it('preserves Node failure behavior for unhandled rejections outside SSR', async () => {
    const script = `
      await import(${JSON.stringify(pathToFileURL(join(root, 'dist/apps/web/site/server/entry.mjs')).href)});
      Promise.reject(new Error('synthetic_unhandled_failure'));
      setTimeout(() => console.log('unexpected_continuation'), 20);
    `;

    await expect(
      execute(process.execPath, ['--input-type=module', '-e', script], {
        cwd: directory,
        timeout: 5000,
      }),
    ).rejects.toMatchObject({ code: 1 });
  });
  it('delegates real Astro conversion errors without recording the query or exception', async () => {
    const gateway = await launch();

    try {
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const request = nodeRequest(
          `${gateway.url}/en/?reviewMarker=synthetic_private_query`,
          {
            method: 'TRACE',
            headers: { host: new URL(gateway.authOrigin).host },
          },
          (incoming) => {
            let body = '';

            incoming.on('data', (chunk) => {
              body += String(chunk);
            });
            incoming.on('end', () => resolve({ status: incoming.statusCode!, body }));
          },
        );

        request.on('error', reject);
        request.end();
      });

      expect(response).toEqual({ status: 500, body: JSON.stringify({ error: 'internal_error' }) });
      const result = await gateway.stop('SIGTERM');

      expect(result.code).toBe(0);
      const logs = JSON.stringify(result.events);

      expect(logs).not.toContain('synthetic_private_query');
      expect(logs).not.toContain('TypeError');
      expect(result.diagnostics).not.toContain('synthetic_private_query');
      expect(result.diagnostics).not.toContain('TypeError');
      expect(result.events).toContainEqual(expect.objectContaining({ event: 'http.request', status: 500 }));
    } finally {
      await gateway.cleanup();
    }
  });
  it('limits Angular rendering by client and globally while continuing to serve its static assets', async () => {
    const gateway = await launch(undefined, '127.0.0.1', false, 'http://app.stack.localhost');

    // Fetch uses the loopback URL for Host, so send the exact configured app authority with node:http.
    function appRequest(path: string, client = 1, method = 'GET', accept = '*/*') {
      return new Promise<{ status?: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const request = nodeRequest(
          new URL(path, gateway.url),
          {
            method,
            signal: AbortSignal.timeout(5000),
            headers: { host: 'app.stack.localhost', 'x-forwarded-for': `192.0.2.${client}`, accept },
          },
          (incoming) => {
            incoming.setEncoding('utf8');
            let body = '';

            incoming.on('data', (chunk: string) => {
              body += chunk;
            });
            incoming.on('error', reject);
            incoming.on('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers, body }));
          },
        );

        request.on('error', reject);
        request.end();
      });
    }

    try {
      const document = await appRequest('/en/foundations');
      const stylesheet = document.body.match(/href="([^"]+\.css)"/)?.[1];

      expect(document.status).toBe(200);
      expect(stylesheet).toBeTruthy();

      for (let count = 0; count < 60; count++) {
        const response = await appRequest('/en/ssr-limit-probe', 1, 'OPTIONS');

        expect(response.status).toBe(405);
        expect(response.headers.allow).toBe('GET, HEAD');
      }

      const unsupported = await appRequest('/unsupported/ssr-limit-probe');

      expect(unsupported.status).toBe(404);
      expect(unsupported.headers['ratelimit']).toBeUndefined();

      for (let client = 1; client <= 10; client++) {
        for (let count = client === 1 ? 1 : 0; count < 60; count++) {
          const response = await appRequest('/en/ssr-limit-probe', client);

          expect(response.status).not.toBe(429);
        }

        if (client === 1) {
          const limited = await appRequest('/en/foundations', client, 'GET', 'text/html');

          expect(limited.status).toBe(429);
          expect(limited.headers['retry-after']).toBeTruthy();
          expect(limited.body).toContain('Too many requests');
        }
      }

      const rejected = await appRequest('/en/foundations', 11);

      expect(rejected.status).toBe(429);
      expect(rejected.headers['retry-after']).toBeTruthy();
      expect(JSON.parse(rejected.body)).toEqual({ error: 'rate_limited' });

      const asset = await appRequest(stylesheet!);

      expect(asset.status).toBe(200);
      expect(asset.headers['content-type']).toContain('text/css');
    } finally {
      await gateway.cleanup();
    }
  }, 30_000);

  it('loads the actual compiled API through the gateway module boundary without starting it', async () => {
    const api = await loadApi(pathToFileURL(join(root, 'dist/apps/web/api/app.js')));

    expect(api.createApp).toBeTypeOf('function');
    expect(api.authConfig).toBeTypeOf('function');
    expect(api.createAuthentication).toBeTypeOf('function');
  });
  it('exports an import-safe ESM app with runtime metadata and no bundled API source', async () => {
    const script = `
      import net from 'node:net';
      let listens = 0, connections = 0, intervals = 0;
      const signals = process.listenerCount('SIGTERM') + process.listenerCount('SIGINT');
      net.Server.prototype.listen = () => { listens++; throw new Error('unexpected listener'); };
      net.Socket.prototype.connect = () => { connections++; throw new Error('unexpected connection'); };
      global.setInterval = () => { intervals++; throw new Error('unexpected interval'); };
      const app = await import(${JSON.stringify(pathToFileURL(join(output, 'app.js')).href)});
      app.createGatewayApp({ api: { createApp: () => (_request, _response, next) => next() } });
      console.log(JSON.stringify({ listens, connections, intervals,
        signals: process.listenerCount('SIGTERM') + process.listenerCount('SIGINT') - signals,
        exports: Object.keys(app).sort() }));
    `;
    const result = await execute(process.execPath, ['--input-type=module', '-e', script], {
      cwd: directory,
      timeout: 5000,
    });

    expect(JSON.parse(result.stdout)).toEqual({
      listens: 0,
      connections: 0,
      intervals: 0,
      signals: 0,
      exports: ['createGatewayApp'],
    });
    const metadataFile = await readFile(join(output, 'package.json'), 'utf8');
    const metadata = JSON.parse(metadataFile);

    expect(metadata.type).toBe('module');
    expect(metadata.exports).toEqual({ '.': './app.js', './app': './app.js' });
    expect(metadata.dependencies.pg).toBe('8.23.1');
    expect(metadata.dependencies['drizzle-orm']).toBe('1.0.0-rc.5');
    expect(metadata.dependencies['injection-js']).toBe('2.6.1');
    expect(metadata.dependencies['express-rate-limit']).toBe('8.5.2');
    expect(metadata.dependencies.zod).toBe('4.6.6');
    expect(metadata.dependencies['zod-openapi']).toBe('6.0.2');
    expect(metadata.dependencies.helmet).toBe('8.3.0');
    const mapFile = await readFile(join(output, 'main.js.map'), 'utf8');
    const map = JSON.parse(mapFile);

    expect(map.sources.some((source: string) => /api\/src\//.test(source))).toBe(false);
    expect(map.sources.some((source: string) => /\.(spec|test)\./.test(source))).toBe(false);
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('mounts /api from its sibling artifact and drains on %s', async (signal) => {
    const gateway = await launch();

    try {
      const specification = await gateway.fetch('/api/openapi.json');
      const document = await specification.json();

      expect(specification.status).toBe(200);
      expect(document.servers).toEqual([{ url: '/api' }]);
      expect(document.paths['/auth/session'].get.operationId).toBe('sessions_getSession');
      const paths = ['/api/', '/api/auth/session', '/api/missing', '/'];
      const responses = await Promise.all(paths.map((path) => gateway.fetch(path)));

      expect(responses.map((response) => response.status)).toEqual([200, 503, 404, 302]);
      for (const response of responses) {
        expect(response.headers.get('x-content-type-options')).toBe('nosniff');
        expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
        expect(response.headers.has('strict-transport-security')).toBe(false);
      }
      const ids = responses.map((response) => response.headers.get('x-request-id'));

      expect(new Set(ids).size).toBe(paths.length);
      const greeting = await responses[0].json();

      expect(greeting).toEqual({ message: 'Hello API' });
      const result = await gateway.stop(signal);
      const requests = result.events.filter((event) => event.event === 'http.request');

      expect(result.code).toBe(0);
      expect(requests).toHaveLength(paths.length + 1);
      expect(result.events.every((event) => event.service === 'web-gateway')).toBe(true);
      expect(result.events.filter((event) => event.event === 'runtime.started')).toHaveLength(1);
      expect(result.events.filter((event) => event.event === 'runtime.stopped')).toHaveLength(1);
    } finally {
      await gateway.cleanup();
    }
  });

  it('does not persist HTTPS session cookies when the ingress is not trusted', async () => {
    const gateway = await launch(postgres.url, undefined, true);

    try {
      const response = await gateway.fetch('/api/auth/session', {
        headers: { 'x-forwarded-proto': 'https' },
      });
      const anonymous = await response.json();

      expect(response.status).toBe(200);
      expect(response.headers.getSetCookie()).toEqual([]);
      const mutation = await gateway.fetch('/api/auth/passkeys/registration/options', {
        method: 'POST',
        headers: {
          origin: gateway.authOrigin,
          'x-forwarded-proto': 'https',
          'x-csrf-token': anonymous.csrfToken,
          'content-type': 'application/json',
        },
        body: '{}',
      });

      expect(mutation.status).toBe(403);

      await expect(mutation.json()).resolves.toEqual({ error: 'csrf_invalid' });
    } finally {
      await gateway.cleanup();
    }
  });

  it.each([
    { trustProxy: undefined, secure: false },
    { trustProxy: '127.0.0.1', secure: true },
    { trustProxy: '1-hop', secure: true },
  ])(
    'uses one inherited auth chain with real PostgreSQL, valid WebAuthn and pool cleanup ($trustProxy)',
    async ({ trustProxy, secure }) => {
      const name = `gateway_${randomUUID()}`;
      const connection = new URL(postgres.url);

      connection.searchParams.set('application_name', name);
      const gateway = await launch(connection.toString(), trustProxy, secure);
      const { authOrigin } = gateway;
      const device = authenticator();
      let cookie = '';
      let token = '';
      let requests = 0;
      const request = async (method: string, path: string, body?: unknown) => {
        const response = await gateway.fetch(`/api/auth${path}`, {
          method,
          headers: {
            origin: authOrigin,
            ...(secure ? { 'x-forwarded-proto': 'https' } : {}),
            cookie,
            'x-csrf-token': token,
            ...(body ? { 'content-type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const updated = response.headers.getSetCookie()[0];

        if (updated) {
          if (secure) {
            expect(updated).toMatch(/^__Host-visomi\.sid=/);
            expect(updated).toContain('Secure');
            expect(updated).toContain('HttpOnly');
            expect(updated).toContain('SameSite=Lax');
            expect(updated).not.toMatch(/;\s*Domain=/i);
          }

          cookie = updated.split(';')[0];
        }

        requests++;
        const empty =
          response.status === 204 || (response.status === 201 && path === '/passkeys/vault/registration/verify');

        if (empty) {
          return { status: response.status, body: undefined };
        }

        const responseBody = await response.json();

        return { status: response.status, body: responseBody };
      };

      try {
        const anonymous = await request('GET', '/session');

        token = anonymous.body.csrfToken;
        expect(anonymous.status).toBe(200);
        expect(anonymous.body.authenticated).toBe(false);
        const denied = await request('GET', '/passkeys');

        expect(denied.status).toBe(401);
        expect(denied.body).toEqual({ error: 'authentication_required' });
        const csrfToken = token;

        token = 'synthetic_invalid_csrf';
        const forbidden = await request('POST', '/passkeys/registration/options', {});

        token = csrfToken;
        expect(forbidden.status).toBe(403);
        expect(forbidden.body).toEqual({ error: 'csrf_invalid' });
        const signup = await request('POST', '/passkeys/registration/options', {
          email: `${randomUUID()}@example.test`,
        });
        const originalCookie = cookie;
        const registered = await request('POST', '/passkeys/registration/verify', {
          challengeId: signup.body.challengeId,
          response: device.register(signup.body.options.challenge, authOrigin, '127.0.0.1'),
        });

        expect(registered.status).toBe(201);
        expect(cookie).not.toBe(originalCookie);
        token = registered.body.csrfToken;
        const mailbox = await readFile(join(directory, 'mailbox.jsonl'), 'utf8');
        const sent = (JSON.parse(mailbox.trim().split('\n').at(-1)!) as { raw: string }).raw;
        const code = sent?.match(/\b\d{6}\b/)?.[0];

        if (!sent || !code) {
          throw new Error('Expected a registration email with a verification code');
        }

        const mail = sent.replaceAll(/=\r?\n/g, '').replaceAll('=3D', '=');

        expect(mail).toContain(`${authOrigin}/static/brand/email/v1/logotype-stack.png`);
        const verified = await request('POST', '/email/verify', { flowId: registered.body.flowId, code });

        expect(verified.status).toBe(200);
        token = verified.body.csrfToken;
        const listed = await request('GET', '/passkeys');

        expect(listed.status).toBe(200);
        expect(listed.body.credentials).toHaveLength(1);

        const vaultDevice = authenticator();
        const vaultRegistration = await request('POST', '/passkeys/vault/registration/options', {});

        expect(vaultRegistration.status).toBe(200);
        expect(vaultRegistration.body.options.rp.id).toBe('127.0.0.1');
        expect(vaultRegistration.body.options.user.name).toContain('Visomi Stack Vault');
        expect(vaultRegistration.body.options.user.id).not.toBe(signup.body.options.user.id);

        const vaultCredential = vaultDevice.register(vaultRegistration.body.options.challenge, authOrigin, '127.0.0.1');
        const storedVault = await request('POST', '/passkeys/vault/registration/verify', {
          challengeId: vaultRegistration.body.challengeId,
          response: vaultCredential,
        });

        expect(storedVault.status).toBe(201);
        const vaultAuthentication = await request('POST', '/passkeys/vault/authentication/options', {});

        expect(vaultAuthentication.body.options.allowCredentials.map(({ id }: { id: string }) => id)).toEqual([
          vaultCredential.id,
        ]);
        const unlocked = await request('POST', '/passkeys/vault/authentication/verify', {
          challengeId: vaultAuthentication.body.challengeId,
          response: vaultDevice.authenticate(vaultAuthentication.body.options.challenge, authOrigin, '127.0.0.1'),
        });

        expect(unlocked.status).toBe(204);
        const logout = await request('POST', '/logout', {});

        expect(logout.status).toBe(204);
        const session = await request('GET', '/session');

        token = session.body.csrfToken;
        expect(session.body.authenticated).toBe(false);
        const wrongPurpose = await request('POST', '/passkeys/authentication/options', {});
        const rejected = await request('POST', '/passkeys/authentication/verify', {
          challengeId: wrongPurpose.body.challengeId,
          response: vaultDevice.authenticate(wrongPurpose.body.options.challenge, authOrigin, '127.0.0.1'),
        });

        expect(rejected.status).toBe(400);
        expect(rejected.body).toEqual({ error: 'passkey_invalid' });
        const pending = await request('POST', '/passkeys/authentication/options', {});
        const login = await request('POST', '/passkeys/authentication/verify', {
          challengeId: pending.body.challengeId,
          response: device.authenticate(pending.body.options.challenge, authOrigin, '127.0.0.1', {
            userId: registered.body.user.id,
          }),
        });

        expect(login.status).toBe(200);
        expect(login.body.user.id).toBe(registered.body.user.id);
        const active = await probe.pool.query('SELECT count(*) FROM pg_stat_activity WHERE application_name = $1', [
          name,
        ]);

        expect(Number(active.rows[0].count)).toBeGreaterThan(0);
        const result = await gateway.stop('SIGTERM');
        const closed = await probe.pool.query('SELECT count(*) FROM pg_stat_activity WHERE application_name = $1', [
          name,
        ]);

        expect(result.code).toBe(0);
        expect(Number(closed.rows[0].count)).toBe(0);
        expect(result.events.filter((event) => event.event === 'http.request')).toHaveLength(requests - 4);
        expect(result.events.every((event) => event.service === 'web-gateway')).toBe(true);
      } finally {
        await gateway.cleanup();
      }
    },
  );
});
