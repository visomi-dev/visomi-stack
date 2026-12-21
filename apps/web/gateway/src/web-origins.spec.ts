import type { IncomingMessage } from 'node:http';

import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import { continuationPath, documentOwner, hasHost, webOrigins } from './web-origins';

describe('web origins', () => {
  it('uses checkout-local hosts when no origins are configured', () => {
    expect(webOrigins({ NODE_ENV: 'test' }, 47800)).toEqual({
      site: 'http://site.stack.localhost:47800',
      auth: 'http://auth.stack.localhost:47800',
      app: 'http://app.stack.localhost:47800',
      vault: 'http://vault.stack.localhost:47800',
    });
  });

  const production = {
    NODE_ENV: 'production',
    SITE_ORIGIN: 'https://site.example.test',
    AUTH_ORIGIN: 'https://auth.example.test',
    APP_ORIGIN: 'https://app.example.test',
    VAULT_ORIGIN: 'https://vault.example.test',
  };

  it('uses the configured origins in production', () => {
    expect(webOrigins(production, 47800)).toEqual({
      site: production.SITE_ORIGIN,
      auth: production.AUTH_ORIGIN,
      app: production.APP_ORIGIN,
      vault: production.VAULT_ORIGIN,
    });
  });

  it.each(['SITE_ORIGIN', 'AUTH_ORIGIN', 'APP_ORIGIN', 'VAULT_ORIGIN'])(
    'rejects missing and blank %s in production',
    (name) => {
      expect(() => webOrigins({ ...production, [name]: undefined }, 47800)).toThrow('gateway_configuration_invalid');
      expect(() => webOrigins({ ...production, [name]: '  ' }, 47800)).toThrow('gateway_configuration_invalid');
    },
  );

  it.each(['AUTH_RP_ID', 'VAULT_RP_ID'])('rejects %s from a different origin', (name) => {
    expect(() => webOrigins({ ...production, [name]: 'wrong.example.test' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
  });

  it('accepts explicit RP IDs that match their owning hosts', () => {
    expect(
      webOrigins({ ...production, AUTH_RP_ID: 'auth.example.test', VAULT_RP_ID: 'vault.example.test' }, 47800),
    ).toMatchObject({
      auth: production.AUTH_ORIGIN,
      vault: production.VAULT_ORIGIN,
    });
  });

  it('rejects path-bearing origins and repeated hostnames', () => {
    expect(() => webOrigins({ AUTH_ORIGIN: 'https://auth.example.test/path' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
    expect(() => webOrigins({ AUTH_ORIGIN: 'http://app.stack.localhost:47801' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
  });

  it('requires one exact Host header and a consistent forwarded host', () => {
    const origin = 'http://vault.stack.localhost:47800';
    const host = new URL(origin).host;
    const request = {
      headers: { host, 'x-forwarded-host': host },
      rawHeaders: ['Host', host, 'X-Forwarded-Host', host],
    } as IncomingMessage;

    expect(hasHost(request, origin)).toBe(true);
    expect(hasHost(request, 'http://vault.stack.localhost:47801')).toBe(false);
    request.headers['x-forwarded-host'] = 'app.stack.localhost:47800';
    expect(hasHost(request, origin)).toBe(false);
    request.headers['x-forwarded-host'] = host;
    request.rawHeaders.push('Host', host);
    expect(hasHost(request, origin)).toBe(false);
  });

  it('passes the public snapshot to Angular and scopes Google policy to auth documents', async () => {
    const snapshot = { authenticated: false, user: null, access: 'anonymous' as const, method: null, nextStep: null };
    const origins = webOrigins({ NODE_ENV: 'test' }, 47800);
    const app = createGatewayApp({
      api: {
        createApp: () => ((_request, response) => response.json({})) satisfies RequestHandler,
        authConfig: vi.fn<ApiModule['authConfig']>(),
        createAuthentication: vi.fn<ApiModule['createAuthentication']>(),
      },
      origins,
      auth: { middleware: [], googleEnabled: true, snapshot: () => snapshot },
      authApplication: {
        clientDirectory: '/synthetic/auth/browser',
        createApp:
          ({ authContext }) =>
          (request, response) =>
            response.json(authContext?.(request)),
      },
    });
    const documentHeaders = vi.fn();
    const rendered = await dispatch(app, '/app/en/auth/sign-in', documentHeaders, { host: new URL(origins.auth).host });

    expect(rendered.body).toEqual({ available: true, session: snapshot });
    expect(documentHeaders.mock.calls[0][0]['content-security-policy']).toContain('accounts.google.com');
    const apiHeaders = vi.fn();

    await dispatch(app, '/api/', apiHeaders, { host: new URL(origins.app).host });

    expect(apiHeaders.mock.calls[0][0]['content-security-policy']).not.toContain('accounts.google.com');
  });
});

describe('document boundaries', () => {
  it.each([
    [undefined, undefined],
    [`/app/en/${'x'.repeat(512)}`, undefined],
    ['/app/en/home?value=\\', undefined],
    ['/app/en/home#fragment', undefined],
    ['/app/en/home?value=\u001f', undefined],
    ['/app/en/home?value=\u007f', undefined],
    ['/app/en/db-example/vault?tenantId=synthetic', '/app/en/db-example/vault'],
    ['/app/es/security/sessions', '/app/es/security/sessions'],
    ['/app/en/unknown', undefined],
    ['https://outside.example.test/app/en/account', undefined],
  ])('validates return target %s', (path, expected) => {
    expect(continuationPath(path)).toBe(expected);
  });

  it('retains only the validated query values that identify the destination', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const vault = `/app/en/db-example/vault?tenantId=${id}&scopeId=${id}&objectId=${id}`;
    const hybrid = `/app/en/db-example/${id}/${id}/${id}`;
    const pairing = `/app/es/security?tenantId=${id}&scopeId=${id}&objectId=${id}`;
    const backup = `/app/es/security?sample=vault-backup&tenantId=${id}&scopeId=${id}&objectId=${id}&requestId=${id}`;
    const device = `/app/en/security/devices/review?requestId=${id}`;

    expect(continuationPath(vault)).toBe(vault);
    expect(continuationPath(hybrid)).toBe(hybrid);
    expect(continuationPath(pairing)).toBe(pairing);
    expect(continuationPath(backup)).toBe(backup);
    expect(continuationPath(`${backup}&sample=synthetic-proof`)).toBe('/app/es/security');
    expect(continuationPath(backup.split('&requestId')[0])).toBe(backup.split('&requestId')[0]);
    expect(continuationPath(device)).toBe(device);
    expect(continuationPath(`${vault}&token=synthetic`)).toBe('/app/en/db-example/vault');
    expect(continuationPath('/app/en/security?sample=vault-backup')).toBe('/app/en/security');
    expect(continuationPath('/app/en/security?sample=other')).toBe('/app/en/security');
    expect(continuationPath('/app/en/security/devices/review?unrelated=breaks')).toBe(
      '/app/en/security/devices/review',
    );
    expect(continuationPath('/app/en/security/devices/review?requestId=invalid')).toBe(
      '/app/en/security/devices/review',
    );
    expect(continuationPath('/app/en/account?token=synthetic')).toBe('/app/en/account');
  });

  it.each([
    ['/auth/sign-in', undefined, 'auth'],
    ['/db-example', undefined, 'vault'],
    ['/db-example/cloud', undefined, 'app'],
    ['/db-example/vault', undefined, 'vault'],
    ['/security', { sample: 'vault-backup' }, 'vault'],
    ['/security', { tenantId: 'synthetic' }, 'vault'],
    ['/security', { sample: 'unrelated' }, 'app'],
    ['/security', undefined, 'app'],
  ])('assigns %s to its owning surface', (path, query, surface) => {
    expect(documentOwner(path, query)).toBe(surface);
  });
});
