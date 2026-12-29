import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { initializeObservability } from '@visomi-stack/web-backend-shared';
import type { RequestHandler } from 'express';
import { expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import { webOrigins } from './web-origins';

const apiHandler: RequestHandler = (_request, _response, next) => next();
const api: ApiModule = {
  createApp: () => apiHandler,
  authConfig: vi.fn(),
  createAuthentication: vi.fn(),
};

const splitEnvironment = {
  SITE_ORIGIN: 'http://site.stack.localhost:47800',
  AUTH_ORIGIN: 'http://auth.stack.localhost:47800',
  APP_ORIGIN: 'http://app.stack.localhost:47800',
  VAULT_ORIGIN: 'http://vault.stack.localhost:47800',
};

it.each([{ NODE_ENV: 'production', SITE_ORIGIN: 'https://public.example.test' }, splitEnvironment])(
  'normalizes only the public policy URL at $SITE_ORIGIN',
  async (environment) => {
    const lines: string[] = [];
    const spans = new InMemorySpanExporter();
    const observability = initializeObservability({
      service: 'web-gateway',
      version: '0.0.1',
      destination: { write: (line) => lines.push(line) },
      spanExporter: spans,
    });
    const visited = vi.fn();
    const app = createGatewayApp({
      api,
      origins: webOrigins(environment, 47800),
      observability,
      site: {
        clientDirectory: '/synthetic/site/client',
        handler: (request, response) => {
          visited(request.url, request.originalUrl);
          response.json({ page: 'synthetic_site' });
        },
      },
    });
    const host = new URL(environment.SITE_ORIGIN).host;
    const query = '?sample=%2Fnext&sample=other';
    const paths = [
      ['/en/privacy-policy', '/en/privacy-policy/'],
      ['/en/privacy-policy/', '/en/privacy-policy/'],
      ['/es/privacy-policy', '/es/privacy-policy/'],
      ['/es/privacy-policy/', '/es/privacy-policy/'],
      ['/en/architecture', '/en/architecture'],
    ];

    try {
      for (const method of ['GET', 'HEAD']) {
        for (const [path, expected] of paths) {
          const headers = vi.fn();
          const result = await dispatch(app, path + query, headers, { host }, method);

          expect(result).toEqual({ status: 200, body: method === 'HEAD' ? undefined : { page: 'synthetic_site' } });
          expect(headers.mock.calls[0][0].location).toBeUndefined();
          expect(visited).toHaveBeenLastCalledWith(expected + query, path + query);
        }
      }

      expect(lines.map((line) => JSON.parse(line))).toEqual(
        Array.from({ length: paths.length * 2 }, () => expect.objectContaining({ event: 'http.request', status: 200 })),
      );
      expect(spans.getFinishedSpans().map((span) => span.attributes['operation'])).toEqual(
        Array.from({ length: paths.length * 2 }, () => 'site.page'),
      );
      expect(lines.join('')).not.toContain(query);
      expect(JSON.stringify(spans.getFinishedSpans().map((span) => span.attributes))).not.toContain(query);
    } finally {
      await observability.shutdown();
    }
  },
);
