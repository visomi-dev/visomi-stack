import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RequestHandler } from 'express';
import { expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import type { WebOrigins } from './web-origins';

const split = {
  mode: 'split',
  site: 'https://site.example.test',
  auth: 'https://auth.example.test',
  app: 'https://app.example.test',
  vault: 'https://vault.example.test',
} as const;
const single = { mode: 'single', site: split.site } as const;
const spanishPage = '<html lang="es"><h1>Demasiadas solicitudes</h1></html>';
const serveApi: RequestHandler = (_request, response) => response.json({ api: true });
const address = '2001:db8:1::1';

it.each([
  {
    origins: single,
    prefix: '/app',
    budgets: [
      [
        [single.site, '/app/es/home'],
        [single.site, '/app/es/auth/sign-in'],
        [single.site, '/app/es/vault'],
      ],
    ],
  },
  {
    origins: split,
    prefix: '',
    budgets: [[[split.app, '/es/home']], [[split.auth, '/es/sign-in']], [[split.vault, '/es/']]],
  },
] as const)(
  'enforces each $origins.mode document budget before restoring the session or rendering',
  async ({ origins, prefix, budgets }) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-document-limit-'));

    try {
      const errorDirectory = join(directory, 'es/system-errors/4xx');

      await mkdir(errorDirectory, { recursive: true });

      await writeFile(join(errorDirectory, 'index.html'), spanishPage);

      const { send, restore, render } = fixture(origins, directory);
      const [[appOrigin, home]] = budgets[0];
      const excluded = [
        [appOrigin, `${prefix}/es/main.js`, { 'sec-fetch-dest': 'script' }],
        [appOrigin, `${prefix}/es/manifest`, { 'sec-fetch-dest': 'manifest' }],
        [appOrigin, '/api/auth/session', {}],
        [appOrigin, '/healthz', {}],
        [appOrigin, '/telemetry/config', {}],
        [origins.site, '/es/public', {}],
        [origins.site, '/socket.io/?EIO=4&transport=polling', {}],
      ] as const;

      for (const [origin, path, headers] of excluded) {
        await expect(send(origin, path, address, headers)).resolves.toMatchObject({ status: 200 });
      }

      expect(restore).not.toHaveBeenCalled();
      const assetRenders = render.mock.calls.length;

      for (const [index, documents] of budgets.entries()) {
        for (let hit = 0; hit < 300; hit++) {
          const [origin, path] = documents[hit % documents.length];

          await expect(send(origin, path, address, { 'sec-fetch-dest': 'document' })).resolves.toMatchObject({
            status: 200,
          });
        }

        const [[origin, path]] = documents;
        const blocked = await send(origin, path, address);

        expect(blocked).toMatchObject({
          status: 429,
          headers: {
            'retry-after': '60',
            'cache-control': 'no-store',
            'content-language': 'es',
            'content-type': 'text/html; charset=utf-8',
          },
        });
        expect(String(blocked.body)).toBe(spanishPage);

        await expect(send(origin, path, '2001:db8:1::2')).resolves.toMatchObject({ status: 429 });

        const allowed = (index + 1) * 300;

        expect(restore).toHaveBeenCalledTimes(allowed);
        expect(render).toHaveBeenCalledTimes(assetRenders + allowed);
      }

      await expect(send(appOrigin, home, '2001:db8:2::1')).resolves.toMatchObject({ status: 200 });

      expect(restore).toHaveBeenCalledTimes(budgets.length * 300 + 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it('limits POST /app before restoring the session in single mode', async () => {
  const { send, restore } = fixture(single);
  const headers = { accept: 'application/json' };

  for (let hit = 0; hit < 300; hit++) {
    await expect(send(single.site, '/app', address, headers, 'POST')).resolves.toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    });
  }

  expect(restore).toHaveBeenCalledTimes(300);

  for (const path of ['/app', '/app/']) {
    await expect(send(single.site, path, address, headers, 'POST')).resolves.toMatchObject({
      status: 429,
      body: { error: 'rate_limited' },
      headers: { 'retry-after': '60', 'cache-control': 'no-store' },
    });
  }

  expect(restore).toHaveBeenCalledTimes(300);
});

function fixture(origins: WebOrigins, directory = '/synthetic/site') {
  const restore = vi.fn<RequestHandler>((_request, _response, next) => next());
  const render = vi.fn<RequestHandler>((_request, response) => response.type('html').send('<p>Angular</p>'));
  const application = { clientDirectory: '/synthetic/browser', createApp: () => render };
  const api: ApiModule = {
    createApp: () => serveApi,
    authConfig: vi.fn(),
    createAuthentication: vi.fn(),
  };
  const gateway = createGatewayApp({
    api,
    origins,
    auth: { middleware: [restore] },
    application,
    authApplication: application,
    vaultApplication: application,
    site: {
      clientDirectory: directory,
      handler: (_request, response) => response.type('html').send('<p>Astro</p>'),
    },
    trustProxy: 1,
  });

  async function send(origin: string, path: string, ip: string, headers: Record<string, string> = {}, method = 'GET') {
    const received = vi.fn<(value: ReturnType<ServerResponse['getHeaders']>) => void>();
    const result = await dispatch(
      gateway,
      path,
      received,
      { host: new URL(origin).host, accept: 'text/html', 'x-forwarded-for': `192.0.2.10, ${ip}`, ...headers },
      method,
    );

    return { ...result, headers: received.mock.calls[0][0] };
  }

  return { send, restore, render };
}
