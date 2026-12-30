import type { RequestHandler } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { dispatch } from '../tests/support/dispatch';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import { continuationPath, continuationSurface, hasHost, webOrigins } from './web-origins';

describe('web origins', () => {
  it('uses a checkout-local origin when no origins are configured', () => {
    expect(webOrigins({ NODE_ENV: 'test' }, 47800)).toEqual({
      mode: 'single',
      site: 'http://stack.localhost:47800',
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
      mode: 'split',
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
    expect(() => webOrigins({ ...production, AUTH_ORIGIN: 'https://auth.example.test/path' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
    expect(() => webOrigins({ ...production, AUTH_ORIGIN: 'https://app.example.test:8443' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
  });

  it.each(['invalid origin', 'ftp://stack.localhost', 'http://site.example.test'])(
    'rejects a malformed or insecure configured origin (%s)',
    (site) => {
      expect(() => webOrigins({ SITE_ORIGIN: site }, 47800)).toThrow('gateway_configuration_invalid');
    },
  );

  it('requires a public site origin in production and refuses partial split in development', () => {
    expect(() => webOrigins({ NODE_ENV: 'production' }, 47800)).toThrow('gateway_configuration_invalid');
    expect(() => webOrigins({ AUTH_ORIGIN: production.AUTH_ORIGIN }, 47800)).toThrow('gateway_configuration_invalid');
    expect(() => webOrigins({ ...production, NODE_ENV: 'development', VAULT_ORIGIN: '' }, 47800)).toThrow(
      'gateway_configuration_invalid',
    );
  });

  it('requires the shared RP ID and accepts retired hosts only in single mode', () => {
    const single = {
      NODE_ENV: 'production',
      SITE_ORIGIN: production.SITE_ORIGIN,
      REDIRECT_VAULT_ORIGIN: production.VAULT_ORIGIN,
    };

    expect(webOrigins({ ...single, AUTH_RP_ID: 'site.example.test', VAULT_RP_ID: 'site.example.test' }, 443)).toEqual({
      mode: 'single',
      site: production.SITE_ORIGIN,
      retired: { vault: production.VAULT_ORIGIN },
    });
    expect(() => webOrigins({ ...single, VAULT_RP_ID: 'vault.example.test' }, 443)).toThrow(
      'gateway_configuration_invalid',
    );
    expect(() => webOrigins({ ...production, REDIRECT_VAULT_ORIGIN: 'https://retired.example.test' }, 443)).toThrow(
      'gateway_configuration_invalid',
    );
    expect(() => webOrigins({ ...single, REDIRECT_VAULT_ORIGIN: production.SITE_ORIGIN }, 443)).toThrow(
      'gateway_configuration_invalid',
    );
  });

  it('requires one exact Host header and a consistent forwarded host', () => {
    const origin = 'http://vault.stack.localhost:47800';
    const host = new URL(origin).host;
    const request = {
      headers: { host, 'x-forwarded-host': host },
      rawHeaders: ['Host', host, 'X-Forwarded-Host', host],
    };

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
    const origins = webOrigins(production, 47800);

    if (origins.mode !== 'split') {
      throw new Error('Expected split origins');
    }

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
    const rendered = await dispatch(app, '/en/sign-in', documentHeaders, { host: new URL(origins.auth).host });

    expect(rendered.body).toEqual({ available: true, session: snapshot, googleEnabled: true });
    expect(documentHeaders.mock.calls[0][0]['content-security-policy']).toContain('accounts.google.com');
    const apiHeaders = vi.fn();

    await dispatch(app, '/api/', apiHeaders, { host: new URL(origins.app).host });

    expect(apiHeaders.mock.calls[0][0]['content-security-policy']).not.toContain('accounts.google.com');
  });
});

describe('document boundaries', () => {
  it.each([
    [undefined, undefined],
    [`/en/${'x'.repeat(512)}`, undefined],
    ['/en/home?value=\\', undefined],
    ['/en/home#fragment', undefined],
    ['/en/home?value=\u001f', undefined],
    ['/en/home?value=\u007f', undefined],
    ['/en/?tenantId=synthetic', '/en/'],
    ['/es/security/sessions', '/es/security/sessions'],
    ['/en/unknown', undefined],
    ['https://outside.example.test/en/account', undefined],
  ])('validates return target %s', (path, expected) => {
    expect(continuationPath(path)).toBe(expected);
  });

  it('retains only the validated query values that identify the destination', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const vault = `/en/?tenantId=${id}&scopeId=${id}&objectId=${id}`;
    const hybrid = `/en/db-example/${id}/${id}/${id}`;
    const pairing = `/es/security?tenantId=${id}&scopeId=${id}&objectId=${id}`;
    const backup = `/es/security?sample=vault-backup&tenantId=${id}&scopeId=${id}&objectId=${id}&requestId=${id}`;
    const device = `/en/security/devices/review?requestId=${id}`;

    expect(continuationPath(vault)).toBe(vault);
    expect(continuationPath(hybrid)).toBe(hybrid);
    expect(continuationPath(pairing)).toBe(pairing);
    expect(continuationPath(backup)).toBe(backup);

    const recovery = `${backup.split('&requestId')[0]}&recover=words`;

    expect(continuationPath(recovery)).toBe(recovery);
    expect(continuationPath(`${recovery}&words=abacus`)).toBe('/es/security');
    expect(continuationPath(`${backup}&recover=words`)).toBe('/es/security');
    expect(continuationPath(`${backup}&sample=synthetic-proof`)).toBe('/es/security');
    expect(continuationPath(backup.split('&requestId')[0])).toBe(backup.split('&requestId')[0]);
    expect(continuationPath(device)).toBe(device);
    expect(continuationPath(`${vault}&token=synthetic`)).toBe('/en/');
    expect(continuationPath('/en/security?sample=vault-backup')).toBe('/en/security');
    expect(continuationPath('/en/security?sample=other')).toBe('/en/security');
    expect(continuationPath('/en/security/devices/review?unrelated=breaks')).toBe('/en/security/devices/review');
    expect(continuationPath('/en/security/devices/review?requestId=invalid')).toBe('/en/security/devices/review');
    expect(continuationPath('/en/account?token=synthetic')).toBe('/en/account');
  });

  it('keeps notifications on the vault and drops extra continuation data', () => {
    expect(continuationPath('/en/notifications?token=synthetic')).toBe('/en/notifications');
    expect(continuationSurface('/en/notifications')).toBe('vault');
    expect(continuationPath('/en/notifications/other')).toBeUndefined();
  });

  it.each([
    ['/app/en/home', '/en/home'],
    ['/app/es/db-example/vault?tenantId=invalid', '/es/'],
    ['/app/es/vault/unlock?outside=private', '/es/unlock'],
    ['/app/es/vault/notifications', '/es/notifications'],
    ['/app/en/auth/sign-in', undefined],
    ['/app/fr/home', undefined],
  ])('translates legacy continuation target %s', (path, expected) => {
    expect(continuationPath(path)).toBe(expected);
  });
});
