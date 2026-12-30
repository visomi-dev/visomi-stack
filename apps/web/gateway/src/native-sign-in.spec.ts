import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import { webOrigins } from './web-origins';

const splitEnvironment = {
  SITE_ORIGIN: 'http://site.stack.localhost:47800',
  AUTH_ORIGIN: 'http://auth.stack.localhost:47800',
  APP_ORIGIN: 'http://app.stack.localhost:47800',
  VAULT_ORIGIN: 'http://vault.stack.localhost:47800',
};
const forward: RequestHandler = (_request, _response, next) => next();
const api = {
  createApp: vi.fn<ApiModule['createApp']>(() => forward),
  authConfig: vi.fn(),
  createAuthentication: vi.fn(),
} satisfies ApiModule;

describe('native sign-in routing', () => {
  it.each(['single', 'split'] as const)('serves native association files on the %s auth RP host', async (mode) => {
    const origins =
      mode === 'split'
        ? webOrigins(splitEnvironment, 47800)
        : webOrigins({ SITE_ORIGIN: splitEnvironment.SITE_ORIGIN }, 47800);
    const host = new URL(origins.mode === 'split' ? origins.auth : origins.site).host;
    const android = [{ relation: ['delegate_permission/common.get_login_creds'] }];
    const apple = { webcredentials: { apps: ['1234567890.dev.example.test'] } };
    const middleware = vi.fn<RequestHandler>();
    const gateway = createGatewayApp({
      api,
      origins,
      auth: { nativeAssociations: { android, apple }, middleware: [middleware] },
    });

    for (const [path, body] of [
      ['/.well-known/assetlinks.json', android],
      ['/.well-known/apple-app-site-association', apple],
    ] as const) {
      await expect(
        dispatch(
          gateway,
          path,
          (headers) => {
            expect(headers['content-type']).toContain('application/json');
            expect(headers['location']).toBeUndefined();
          },
          { host, origin: 'https://public.example.test' },
        ),
      ).resolves.toEqual({ status: 200, body });

      await expect(dispatch(createGatewayApp({ api, origins }), path, undefined, { host })).resolves.toMatchObject({
        status: 404,
      });

      if (origins.mode === 'split') {
        for (const surface of ['site', 'app', 'vault'] as const) {
          await expect(
            dispatch(gateway, path, undefined, { host: new URL(origins[surface]).host }),
          ).resolves.toMatchObject({ status: 404 });
        }
      }
    }

    expect(middleware).not.toHaveBeenCalled();
  });

  it('routes the single-origin native entry to the mounted auth application with the same query', async () => {
    const gateway = createGatewayApp({ api });
    const path = '/es/native/sign-in?app=desktop&redirect=dev.example.desktop%3A%2Fauth%2Freturn';

    await expect(
      dispatch(gateway, path, (headers) => expect(headers['location']).toBe(path.replace('/es/', '/app/es/auth/'))),
    ).resolves.toMatchObject({ status: 302 });
  });
});
