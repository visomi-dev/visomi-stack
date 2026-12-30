import { describe, expect, it } from 'vitest';

import { servesApi } from './surface-api';
import type { Surface } from './web-origins';

describe('host API boundaries', () => {
  it.each([
    ['GET', '/auth/session/', ['auth', 'app', 'vault']],
    ['HEAD', '/auth/providers', ['auth', 'app']],
    ['POST', '/auth/logout', ['auth', 'app', 'vault']],
    ['GET', '/auth/methods', ['auth', 'app']],
    ['POST', '/auth/password/sign-in', ['auth']],
    ['POST', '/auth/password/sign-up', ['auth']],
    ['POST', '/auth/google/complete', ['auth']],
    ['POST', '/auth/native/validate', ['auth']],
    ['POST', '/auth/native/authorize', ['auth']],
    ['POST', '/auth/native/exchange', ['auth']],
    ['GET', '/auth/native/authorize', []],
    ['POST', '/auth/passkeys/registration/options', ['auth']],
    ['POST', '/auth/passkeys/authentication/verify', ['auth']],
    ['POST', '/auth/reauth/password/start', ['auth']],
    ['POST', '/auth/reauth/password/complete', ['auth']],
    ['DELETE', '/auth/google/synthetic-id', ['auth']],
    ['GET', '/auth/sessions', ['app']],
    ['POST', '/auth/device-approval/approve', ['app']],
    ['POST', '/auth/device-approval/status', ['auth']],
    ['PATCH', '/auth/passkeys/synthetic-id', ['app']],
    ['DELETE', '/auth/totp', ['app']],
    ['DELETE', '/auth/sessions/synthetic-id', ['app']],
    ['GET', '/admin/observability', ['app']],
    ['GET', '/telemetry/config', []],
    ['GET', '/telemetry/visits/config', []],
    ['POST', '/telemetry/activity', []],
    ['POST', '/telemetry/errors', []],
    ['POST', '/telemetry/performance', []],
    ['POST', '/telemetry/visits', []],
    ['GET', '/example/cloud/policy', ['app']],
    ['GET', '/example/vault/workspaces', ['vault']],
    ['GET', '/notifications/push', ['vault']],
    ['PUT', '/notifications/push', ['vault']],
    ['DELETE', '/notifications/push', ['vault']],
    ['POST', '/notifications/push/test', ['vault']],
    ['GET', '/notifications/push/test', []],
    ['GET', '/auth/passkeys/vault-credentials', ['vault']],
    ['POST', '/auth/passkeys/vault/registration/options', ['vault']],
    ['POST', '/auth/passkeys/vault/registration/verify', ['vault']],
    ['POST', '/auth/passkeys/vault/authentication/options', ['vault']],
    ['POST', '/auth/passkeys/vault/authentication/verify', ['vault']],
    ['GET', '/example/vault-other', []],
    ['GET', '/auth/password/sign-in', []],
    ['POST', '/auth/handoff/exchange', []],
    ['POST', '/auth/handoff/issue', []],
    ['OPTIONS', '/auth/session', []],
  ])('allows %s %s on the owning surfaces', (method, path, owners) => {
    const surfaces: Surface[] = ['auth', 'app', 'vault'];

    expect(surfaces.filter((surface) => servesApi(surface, method, path))).toEqual(owners);
  });
});
