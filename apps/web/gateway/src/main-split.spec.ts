import { describe, expect, it, vi } from 'vitest';

import { boundary, start, stop } from '../tests/support/main-mocks';

describe('split host bootstrap', () => {
  it('composes production surfaces, distinct telemetry, and vault realtime from explicit origins', async () => {
    const domains = {
      site: 'https://site.example.test',
      auth: 'https://auth.example.test',
      app: 'https://app.example.test',
      vault: 'https://vault.example.test',
    };
    const realtime = {
      origin: domains.auth,
      readSession: vi.fn(),
      readUser: vi.fn(),
      watchExpiration: vi.fn(),
    };

    vi.stubEnv('NODE_ENV', 'production');
    for (const [surface, origin] of Object.entries(domains)) {
      vi.stubEnv(`${surface.toUpperCase()}_ORIGIN`, origin);
    }
    vi.stubEnv('DATABASE_URL', 'postgres://synthetic');
    vi.stubEnv('AUTH_APP_PATH', '/synthetic/compiled/auth/server/server.mjs');
    vi.stubEnv('VAULT_APP_PATH', '/synthetic/compiled/vault/server/server.mjs');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime });

    await start();

    expect(boundary.api.authConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: domains.auth,
        rpId: 'auth.example.test',
        destinations: { app: domains.app, vault: domains.vault },
      }),
    );
    expect(boundary.createGatewayApp).toHaveBeenCalledWith(
      expect.objectContaining({ origins: { mode: 'split', ...domains } }),
    );
    expect(boundary.browserTelemetry.mock.calls.map(([options]) => options.origin)).toEqual([
      domains.site,
      domains.app,
      domains.auth,
    ]);
    expect(boundary.attachRealtime).toHaveBeenCalledWith(boundary.server, { ...realtime, vaultOrigin: domains.vault });
    expect(boundary.loadApplication.mock.calls.map(([entry]) => entry.pathname)).toEqual([
      '/synthetic/compiled/app/server/server.mjs',
      '/synthetic/compiled/auth/server/server.mjs',
      '/synthetic/compiled/vault/server/server.mjs',
    ]);

    await stop();

    expect(boundary.closeBrowserTelemetry).toHaveBeenCalledTimes(3);
  });
});
