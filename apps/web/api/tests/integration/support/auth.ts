import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';

import { authSchema, createDatabase } from '@visomi-stack/backend-db';
import type { MailTransport } from '@visomi-stack/backend-shared';
import { testPostgres } from '@visomi-stack/dev-testing/postgres';
import { beforeAll, afterAll, beforeEach, expect } from 'vitest';

import { createApp, createAuthentication, authConfig, type AppOptions } from '../../../src/app';

export const password = 'Synthetic password 42!';

export function authenticationFixture(
  options: Pick<Parameters<typeof authConfig>[0], 'singleOrigin' | 'googleClientSecret' | 'nativeAppsJson'> = {},
  appOptions: Pick<AppOptions, 'push' | 'observability'> = {},
) {
  let postgres: Awaited<ReturnType<typeof testPostgres>>;
  let resource: ReturnType<typeof createDatabase>;
  let server: Server;
  let runtime: ReturnType<typeof createAuthentication>;
  let origin: string;
  const messages: { to: string; raw: string }[] = [];
  let failMail = false;

  beforeAll(async () => {
    const result1 = await testPostgres();

    postgres = result1;
    resource = createDatabase(postgres.url);
    const mail: MailTransport = {
      async send(message) {
        if (failMail) {
          throw new Error('synthetic_delivery_failure');
        }

        messages.push({ to: message.to, raw: message.text });
      },
      close: () => undefined,
    };

    server = createServer();

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const config = authConfig({
      origin,
      rpId: '127.0.0.1',
      secret: 'synthetic-session-secret-more-than-32-bytes',
      googleClientId: 'synthetic-client.apps.googleusercontent.com',
      ...options,
      totpKey: Buffer.alloc(32, 7).toString('base64url'),
    });

    runtime = createAuthentication({ database: resource.db, pool: resource.pool, config, mail });
    server.on('request', createApp({ auth: runtime, ...appOptions }));
  }, 120000);
  beforeEach(async () => {
    await resource.db.delete(authSchema.rateLimits);

    failMail = false;
  });
  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    await resource?.close();

    await postgres?.stop();
  }, 120000);
  const lastCode = (email: string) => {
    const sent = messages.filter((message) => message.to === email).at(-1);
    const code = sent?.raw.match(/\b\d{6}\b/)?.[0];

    expect(code, 'a synthetic SMTP message must contain the expected code').toBeDefined();

    return code!;
  };
  const client = async () => {
    let cookie = '';
    let csrf = '';
    const call = async (
      method: string,
      path: string,
      input?: unknown,
      headers?: Record<string, string>,
      mount = '/auth',
    ) => {
      const callback = path.split('?', 1)[0] === '/google/callback';
      const response = await fetch(`${origin}${mount}${path}`, {
        method,
        ...(callback ? { redirect: 'manual' } : {}),
        headers: {
          cookie,
          ...(callback ? {} : { origin, 'x-csrf-token': csrf }),
          ...(input === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
      const setCookie = response.headers.get('set-cookie');

      if (setCookie) {
        cookie = setCookie.split(';')[0];
      }

      let data;

      if (response.status !== 204 && response.status !== 303) {
        const received = await response.json();

        data = received;
      }

      if (data?.csrfToken) {
        csrf = data.csrfToken;
      }

      return { status: response.status, data, response };
    };
    const first = await call('GET', '/session');

    expect(first.status).toBe(200);

    return {
      call,
      get cookie() {
        return cookie;
      },
      get csrf() {
        return csrf;
      },
    };
  };
  const signup = async (email = `${randomUUID()}@example.test`) => {
    const browser = await client();
    const created = await browser.call('POST', '/password/sign-up', { email, password });

    expect(created.status).toBe(201);
    expect(created.data.access).toBe('unverified');
    const verified = await browser.call('POST', '/email/verify', {
      flowId: created.data.flowId,
      code: lastCode(email),
    });

    expect(verified.status).toBe(200);
    expect(verified.data.access).toBe('full');

    return { browser, email, userId: verified.data.user.id as string };
  };

  return {
    client,
    signup,
    lastCode,
    messages,
    get runtime() {
      return runtime;
    },
    get db() {
      return resource.db;
    },
    get pool() {
      return resource.pool;
    },
    get origin() {
      return origin;
    },
    failDelivery(fail = true) {
      failMail = fail;
    },
  };
}
