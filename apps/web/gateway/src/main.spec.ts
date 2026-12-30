import { describe, expect, it, vi } from 'vitest';

import { boundary, start, stop } from '../tests/support/main-mocks';

describe('gateway executable ownership', () => {
  const androidOrigins = [1, 2].map((byte) => `android:apk-key-hash:${Buffer.alloc(32, byte).toString('base64url')}`);

  it.each([undefined, '', androidOrigins.join(',')])(
    'passes the Android passkey origin list %s to auth',
    async (value) => {
      vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
      vi.stubEnv('AUTH_ANDROID_PASSKEY_ORIGINS', value);

      await start();

      expect(boundary.api.authConfig).toHaveBeenCalledWith(
        expect.objectContaining({ androidPasskeyOrigins: value ? androidOrigins : undefined }),
      );
    },
  );

  it('keeps upstream HTTP connections open past a 60-second proxy idle timeout', async () => {
    await start();

    expect(boundary.createServer).toHaveBeenCalledExactlyOnceWith({ keepAliveTimeout: 65_000 });
  });

  it('starts and closes the compiled test backup transport with the profile', async () => {
    vi.stubEnv('PERSISTENCE_EXAMPLE', 'true');
    vi.stubEnv('PERSISTENCE_DEMOS', 'true');
    const backupObjects = { close: vi.fn() };
    const api = { ...boundary.api, exampleApiVersion: 1, createBackupObjects: () => backupObjects };

    boundary.loadApi.mockResolvedValueOnce(api);

    await start();

    expect(boundary.createGatewayApp.mock.calls[0][0]).toMatchObject({ backupObjects, exampleHarness: true });

    await stop();

    expect(backupObjects.close).toHaveBeenCalledOnce();
  });

  it.each([undefined, 'https://synthetic.example.test'])(
    'owns visit intake independently of technical telemetry for %s',
    async (origin) => {
      vi.stubEnv('SITE_ORIGIN', origin);

      await start();

      expect(boundary.createGatewayApp).toHaveBeenCalledWith(
        expect.objectContaining({
          visits: expect.objectContaining({
            router: expect.any(Function),
            summary: expect.any(Function),
            close: expect.any(Function),
          }),
        }),
      );

      await stop();

      expect(process.exitCode).toBe(0);
    },
  );

  it('passes the explicit single-hop ingress policy to the application', async () => {
    vi.stubEnv('AUTH_TRUST_PROXY', '1-hop');

    await start();

    expect(boundary.createGatewayApp).toHaveBeenCalledWith(expect.objectContaining({ trustProxy: 1 }));
  });

  it('resolves the explicit public asset directory used by source-based development', async () => {
    vi.stubEnv('STATIC_ASSETS_PATH', '/synthetic/compiled/gateway/static');

    await start();

    expect(boundary.createGatewayApp).toHaveBeenCalledWith(
      expect.objectContaining({ staticDirectory: '/synthetic/compiled/gateway/static' }),
    );
  });

  const approvals = { origin: 'https://app.example.test' };

  it('uses the configured Redis transport and closes it with the host', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    vi.stubEnv('REALTIME_REDIS_URL', 'redis://synthetic');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime: approvals });
    const transport = { publish: vi.fn(), subscribe: vi.fn(), close: vi.fn() };

    boundary.redisTransport.mockReturnValue(transport);

    await start();

    expect(transport.subscribe).toHaveBeenCalledOnce();
    const reportFailure = boundary.redisTransport.mock.calls[0][1];

    reportFailure();
    expect(boundary.observability.event).toHaveBeenCalledWith('runtime.failed');

    await stop();

    expect(transport.close).toHaveBeenCalledOnce();
  });

  it('does not listen if shutdown begins while subscribing to events', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    vi.stubEnv('REALTIME_REDIS_URL', 'redis://synthetic');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime: approvals });
    let subscribed!: () => void;
    const subscription = new Promise<void>((resolve) => {
      subscribed = resolve;
    });

    boundary.redisTransport.mockReturnValue({ subscribe: () => subscription, close: vi.fn() });

    await start();

    boundary.signals.get('SIGTERM')!();
    subscribed();

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.server.listen).not.toHaveBeenCalled();
  });

  it.each([false, true])('provides a transport-neutral publisher when realtime is enabled=%s', async (enabled) => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime: enabled ? approvals : undefined });

    await start();

    const { realtimePublisher } = boundary.api.createAuthentication.mock.calls[0][0];

    await realtimePublisher.notifyDeviceApproval('synthetic-request');

    await realtimePublisher.notifySession('synthetic-session');

    await realtimePublisher.notifyUser('synthetic-user');

    expect(boundary.notifyDeviceApproval.mock.calls).toEqual(enabled ? [['synthetic-request']] : []);
    expect(boundary.notifySession.mock.calls).toEqual(enabled ? [['synthetic-session']] : []);
    expect(boundary.notifyUser.mock.calls).toEqual(enabled ? [['synthetic-user']] : []);
  });

  it.each([false, true])('closes upgraded connections before the database when close fails=%s', async (fails) => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime: approvals });

    if (fails) {
      boundary.closeRealtime.mockRejectedValue(new Error('SYNTHETIC_CLOSE_FAILURE'));
    }

    await start();

    expect(boundary.loadRealtime.mock.calls[0][0].pathname).toMatch(/\/realtime\/app.js$/);
    expect(boundary.attachRealtime).toHaveBeenCalledWith(boundary.server, { ...approvals, singleOrigin: true });
    expect(boundary.attachRealtime.mock.invocationCallOrder[0]).toBeLessThan(
      boundary.server.listen.mock.invocationCallOrder[0],
    );

    await stop();

    expect(boundary.closeRealtime.mock.invocationCallOrder[0]).toBeLessThan(
      boundary.database.close.mock.invocationCallOrder[0],
    );
    expect(boundary.server.close).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(fails ? 1 : 0);
  });

  it('does not attach realtime if shutdown begins while loading the factory', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    boundary.api.createAuthentication.mockReturnValue({ ...boundary.auth, realtime: approvals });
    let loaded!: (module: { attachRealtimeServer: typeof boundary.attachRealtime }) => void;

    boundary.loadRealtime.mockReturnValue(new Promise((resolve) => (loaded = resolve)));

    await start();

    boundary.signals.get('SIGTERM')!();
    loaded({ attachRealtimeServer: boundary.attachRealtime });

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.attachRealtime).not.toHaveBeenCalled();
    expect(boundary.server.listen).not.toHaveBeenCalled();
  });

  it.each([undefined, 'https://frontend.example.test'])(
    'mounts browser telemetry by default using origin %s',
    async (origin) => {
      vi.stubEnv('SITE_ORIGIN', origin);

      await start();

      expect(boundary.browserAssets).toHaveBeenCalledWith(boundary.site.clientDirectory);
      expect(boundary.browserTelemetry).toHaveBeenCalledWith({
        observability: boundary.observability,
        assets: { 'web-site': new Map(), 'web-app': new Map() },
        origin: origin ?? 'http://stack.localhost:3456',
      });
      expect(boundary.createGatewayApp).toHaveBeenCalledWith(
        expect.objectContaining({
          browserTelemetry: {
            context: 'synthetic-context',
            router: 'synthetic-router',
            close: boundary.closeBrowserTelemetry,
          },
        }),
      );

      await stop();

      expect(boundary.closeBrowserTelemetry).toHaveBeenCalledOnce();
    },
  );

  it('still captures Angular errors when the website is unavailable', async () => {
    boundary.loadSite.mockResolvedValue(undefined);

    await start();

    expect(boundary.browserTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({ assets: { 'web-app': new Map() } }),
    );
  });
  it('does not create intake resources after shutdown while the asset allowlist is loading', async () => {
    let loaded!: (assets: Map<string, unknown>) => void;

    boundary.browserAssets.mockReturnValue(new Promise((resolve) => (loaded = resolve)));

    await start();

    boundary.signals.get('SIGTERM')!();
    loaded(new Map());

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.browserTelemetry).not.toHaveBeenCalled();
    expect(boundary.server.listen).not.toHaveBeenCalled();
  });
  it('uses default networking and the adjacent compiled API when no overrides are configured', async () => {
    vi.stubEnv('HOST', undefined);
    vi.stubEnv('PORT', undefined);
    vi.stubEnv('API_APP_PATH', '');
    vi.stubEnv('SITE_APP_PATH', '');
    vi.stubEnv('APPLICATION_APP_PATH', '');

    await start();

    expect(boundary.server.listen).toHaveBeenCalledWith(3000, 'localhost', expect.any(Function));
    expect(boundary.loadApi.mock.calls[0][0].pathname).toMatch(/\/api\/app.js$/);
    expect(boundary.loadSite.mock.calls[0][0].pathname).toMatch(/\/site\/server\/entry.mjs$/);
    expect(boundary.loadApplication.mock.calls[0][0].pathname).toMatch(/\/app\/server\/server.mjs$/);
  });

  it.each([false, true])('does not fail startup if optional Nx readiness fails: %s', async (fails) => {
    vi.stubEnv('NX_READY_SIGNAL_SOCKET', '/synthetic/ready.sock');

    if (fails) {
      boundary.ready.mockImplementation(() => {
        throw new Error('SYNTHETIC_OPTIONAL_READY');
      });
    }

    await start();

    boundary.server.listen.mock.calls[0][2]();

    await vi.dynamicImportSettled();

    expect(boundary.ready).toHaveBeenCalledWith(boundary.server);
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.started');
  });

  it('reports an idle pool failure using only a controlled operational event', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');

    await start();

    boundary.createDatabase.mock.calls[0][1]();
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.failed');
  });

  it('handles listener failure and an unsuccessful telemetry flush', async () => {
    await start();

    boundary.observability.shutdown.mockResolvedValue(false);
    boundary.events.get('error')!();

    await vi.advanceTimersByTimeAsync(0);

    expect(process.exitCode).toBe(1);
    expect(boundary.observability.event).toHaveBeenCalledWith('runtime.failed', 'startup_failed');
  });

  it('does not restart shutdown when module loading rejects after a signal', async () => {
    let reject!: (error: Error) => void;

    boundary.loadApi.mockReturnValue(new Promise((_resolve, failed) => (reject = failed)));

    await start();

    boundary.signals.get('SIGTERM')!();
    reject(new Error('SYNTHETIC_LATE_IMPORT_FAILURE'));

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.server.close).toHaveBeenCalledOnce();
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.stopped', 'none');
  });
  it('loads the compiled public API and initializes one host runtime', async () => {
    await start();

    expect(boundary.initialize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ service: 'web-gateway' }));
    expect(boundary.loadApi.mock.calls[0][0].href).toBe('file:///synthetic/compiled/api/app.js');
    expect(boundary.createGatewayApp).toHaveBeenCalledWith({
      api: boundary.api,
      site: boundary.site,
      database: undefined,
      appVisits: undefined,
      origins: { mode: 'single', site: 'http://stack.localhost:3456' },
      authApplication: undefined,
      vaultApplication: undefined,
      hostTelemetry: undefined,
      application: boundary.application,
      auth: undefined,
      observability: boundary.observability,
      browserTelemetry: boundary.browserTelemetry.mock.results[0].value,
      staticDirectory: expect.stringMatching(/gateway\/src\/static\/$/),
      visits: expect.objectContaining({ router: expect.any(Function) }),
    });
    expect(boundary.server.on).toHaveBeenCalledWith('request', 'synthetic-app');
    expect(boundary.server.listen).toHaveBeenCalledWith(3456, '127.0.0.1', expect.any(Function));
    expect(boundary.createDatabase).not.toHaveBeenCalled();
    boundary.server.listen.mock.calls[0][2]();
    expect(boundary.observability.event).toHaveBeenCalledWith('runtime.started');
  });

  it('creates one pool and passes the API-owned authentication chain to the host', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    vi.stubEnv('AUTH_TRUST_PROXY', '127.0.0.1, ::1');

    await start();

    expect(boundary.database.pool.query).toHaveBeenCalledExactlyOnceWith('SELECT 1');
    expect(boundary.api.createAuthentication).toHaveBeenCalledExactlyOnceWith({
      database: boundary.database.db,
      pool: boundary.database.pool,
      config: {},
      realtimePublisher: expect.any(Object),
    });
    const database = boundary.database.db;

    expect(boundary.createGatewayApp).toHaveBeenCalledWith(
      expect.objectContaining({ auth: boundary.auth, database, trustProxy: ['127.0.0.1', '::1'] }),
    );

    await stop();

    expect(boundary.database.close).toHaveBeenCalledOnce();
    expect(boundary.database.close.mock.invocationCallOrder[0]).toBeLessThan(
      boundary.observability.shutdown.mock.invocationCallOrder[0],
    );
  });

  it.each(['SIGTERM', 'SIGINT'])('drains and flushes exactly once on repeated %s', async (signal) => {
    await start();

    boundary.signals.get(signal)!();
    boundary.signals.get(signal)!();

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.server.close).toHaveBeenCalledOnce();
    expect(boundary.observability.shutdown).toHaveBeenCalledExactlyOnceWith(1000);
    expect(process.exitCode).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sanitizes failed module loading without opening a port', async () => {
    boundary.loadApi.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_PATH'));

    await start();

    expect(boundary.server.listen).not.toHaveBeenCalled();
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.failed', 'startup_failed');
    expect(process.exitCode).toBe(1);
  });

  it.each([
    ['PORT', 'invalid'],
    ['AUTH_ORIGIN', 'file:///synthetic'],
    ['AUTH_ORIGIN', 'https://frontend.example.test/synthetic'],
  ])('rejects invalid %s configuration before importing the API (%s)', async (key, value) => {
    vi.stubEnv(key, value);

    await start();

    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith(
      'runtime.failed',
      'gateway_configuration_invalid',
    );
    expect(boundary.loadApi).not.toHaveBeenCalled();
    expect(boundary.server.listen).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('closes an owned pool after failed database startup', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    boundary.database.pool.query.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_DATABASE'));

    await start();

    expect(boundary.database.close).toHaveBeenCalledOnce();
    expect(boundary.server.listen).not.toHaveBeenCalled();
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.failed', 'startup_failed');
    expect(process.exitCode).toBe(1);
  });

  it('flushes telemetry even when database cleanup fails', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');

    await start();

    boundary.database.close.mockRejectedValue(new Error('SYNTHETIC_PRIVATE_DATABASE'));

    await stop();

    expect(boundary.observability.shutdown).toHaveBeenCalledOnce();
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.failed', 'shutdown_failed');
    expect(process.exitCode).toBe(1);
  });

  it('does not create resources after shutdown interrupts module loading', async () => {
    let resolve: (api: typeof boundary.api) => void = noop;

    boundary.loadApi.mockReturnValue(new Promise((ready) => (resolve = ready)));

    await start();

    await stop();

    resolve(boundary.api);

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.createDatabase).not.toHaveBeenCalled();
    expect(boundary.server.listen).not.toHaveBeenCalled();
  });

  it('does not listen when database connectivity finishes after shutdown', async () => {
    let resolve: () => void = noop;

    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    boundary.database.pool.query.mockReturnValue(new Promise<void>((ready) => (resolve = ready)));

    await start();

    await stop();

    resolve();

    await vi.advanceTimersByTimeAsync(0);

    expect(boundary.database.close).toHaveBeenCalledOnce();
    expect(boundary.server.listen).not.toHaveBeenCalled();
  });

  it('enforces the drain and shutdown deadlines', async () => {
    boundary.server.close.mockImplementation(() => undefined);
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

    await start();

    boundary.signals.get('SIGTERM')!();

    await vi.advanceTimersByTimeAsync(3000);

    expect(boundary.server.closeAllConnections).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2000);

    expect(exit).toHaveBeenCalledWith(1);
    expect(boundary.observability.event).toHaveBeenCalledExactlyOnceWith('runtime.failed', 'shutdown_timeout');
  });
});

const mailCloseCases = [false, true].flatMap((queued) => [false, true].map((fails) => ({ queued, fails })));

it.each(mailCloseCases)(
  'closes its mail resource and PostgreSQL: $queued queued, $fails failed',
  async ({ queued, fails }) => {
    vi.stubEnv('DATABASE_URL', 'postgresql://synthetic/unused');
    vi.stubEnv('GOOGLE_AUTH_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('AUTH_TOTP_ENCRYPTION_KEY', 'synthetic-key');
    vi.stubEnv('QUEUE_REDIS_URL', queued ? 'redis://synthetic:6379' : '');
    boundary.smtpConfig.mockReturnValue({ host: 'smtp.example.test' });
    const resource = queued ? boundary.queue : boundary.smtp;

    if (fails) {
      resource.close.mockImplementation(() => {
        throw new Error('synthetic_mail_close_failure');
      });
    }

    await start();

    boundary.createMailQueue.mock.calls[0]?.[2]();

    await stop();

    expect(boundary.createSmtp).toHaveBeenCalledTimes(queued ? 0 : 1);
    expect(boundary.createMailQueue).toHaveBeenCalledTimes(queued ? 1 : 0);
    expect(resource.close).toHaveBeenCalledOnce();
    expect(boundary.database.close).toHaveBeenCalledOnce();
    expect(boundary.observability.event).toHaveBeenCalledWith(
      fails ? 'runtime.failed' : 'runtime.stopped',
      fails ? 'shutdown_failed' : 'none',
    );
  },
);

const noop = () => undefined;
