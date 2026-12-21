import type * as BackendWeb from '@visomi-stack/web-backend-shared';
import type * as Backend from '@visomi-stack/backend-shared';
import { afterEach, beforeEach, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  signals: new Map<string, () => void>(),
  events: new Map<string, () => void>(),
  server: {
    once: vi.fn(),
    on: vi.fn(),
    prependListener: vi.fn(),
    listen: vi.fn(),
    close: vi.fn(),
    closeAllConnections: vi.fn(),
  },
  observability: { event: vi.fn(), shutdown: vi.fn(), captureJobContext: vi.fn() },
  database: { db: {}, pool: { query: vi.fn() }, close: vi.fn() },
  api: { authConfig: vi.fn(), createAuthentication: vi.fn(), createApp: vi.fn() },
  auth: { middleware: [] },
  initialize: vi.fn(),
  createDatabase: vi.fn(),
  smtpConfig: vi.fn(),
  createSmtp: vi.fn(),
  createMailQueue: vi.fn(),
  queue: { enqueue: vi.fn(), close: vi.fn() },
  smtp: { send: vi.fn(), close: vi.fn() },
  createServer: vi.fn(),
  createGatewayApp: vi.fn(),
  loadApi: vi.fn(),
  loadSite: vi.fn(),
  loadApplication: vi.fn(),
  loadRealtime: vi.fn(),
  attachRealtime: vi.fn(),
  closeRealtime: vi.fn(),
  notifyDeviceApproval: vi.fn(),
  notifySession: vi.fn(),
  notifyUser: vi.fn(),
  redisTransport: vi.fn(),
  application: { createApp: vi.fn(), clientDirectory: '/synthetic/app/browser' },
  browserAssets: vi.fn(),
  browserTelemetry: vi.fn(),
  closeBrowserTelemetry: vi.fn(),
  site: { handler: vi.fn(), clientDirectory: '/synthetic/site/client' },
  ready: vi.fn(),
}));

vi.mock('node:http', () => ({ createServer: boundary.createServer }));
vi.mock('@visomi-stack/web-backend-shared', async (original) => {
  const { httpConnectionDrainer, proxyConfiguration } = await original<typeof BackendWeb>();

  return {
    httpConnectionDrainer,
    proxyConfiguration,
    initializeObservability: boundary.initialize,
    browserAssets: boundary.browserAssets,
    createBrowserTelemetry: boundary.browserTelemetry,
    createVisitAnalytics: () => ({ router: vi.fn(), summary: vi.fn(), close: vi.fn() }),
  };
});
vi.mock('@visomi-stack/backend-db', () => ({ createDatabase: boundary.createDatabase }));
vi.mock('@visomi-stack/backend-shared', async (original) => {
  const shared = await original<typeof Backend>();

  return {
    ...shared,
    createRedisRealtimeTransport: boundary.redisTransport,
    smtpConfig: boundary.smtpConfig,
    createSmtp: boundary.createSmtp,
    createMailQueue: boundary.createMailQueue,
  };
});
vi.mock('../../src/api-module', () => ({ loadApi: boundary.loadApi }));
vi.mock('../../src/site-module', () => ({ loadSite: boundary.loadSite }));
vi.mock('../../src/application-module', () => ({ loadApplication: boundary.loadApplication }));
vi.mock('../../src/realtime-module', () => ({ loadRealtime: boundary.loadRealtime }));
vi.mock('../../src/app', () => ({ createGatewayApp: boundary.createGatewayApp }));
vi.mock('@nx/js/ready-signal', () => ({ emitReadySignal: boundary.ready }));

const originalExitCode = process.exitCode;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('REALTIME_REDIS_URL', '');
  vi.stubEnv('QUEUE_REDIS_URL', '');
  vi.stubEnv('API_APP_PATH', '/synthetic/compiled/api/app.js');
  vi.stubEnv('SITE_APP_PATH', '/synthetic/compiled/site/server/entry.mjs');
  vi.stubEnv('APPLICATION_APP_PATH', '/synthetic/compiled/app/server/server.mjs');
  vi.stubEnv('AUTH_TRUST_PROXY', '');
  vi.stubEnv('PERSISTENCE_EXAMPLE', undefined);
  vi.stubEnv('PERSISTENCE_DEMOS', undefined);
  vi.stubEnv('HOST', '127.0.0.1');
  vi.stubEnv('PORT', '3456');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('NX_READY_SIGNAL_SOCKET', '');
  vi.stubEnv('AUTH_ORIGIN', undefined);
  boundary.browserAssets.mockResolvedValue(new Map());
  boundary.browserTelemetry.mockReturnValue({
    context: 'synthetic-context',
    router: 'synthetic-router',
    close: boundary.closeBrowserTelemetry,
  });
  boundary.signals.clear();
  boundary.events.clear();
  boundary.initialize.mockReturnValue(boundary.observability);
  boundary.createDatabase.mockReturnValue(boundary.database);
  boundary.smtpConfig.mockReturnValue(undefined);
  boundary.createSmtp.mockReturnValue(boundary.smtp);
  boundary.createMailQueue.mockReturnValue(boundary.queue);
  boundary.database.pool.query.mockResolvedValue({ rows: [] });
  boundary.database.close.mockResolvedValue(undefined);
  boundary.observability.shutdown.mockResolvedValue(true);
  boundary.api.authConfig.mockReturnValue({});
  boundary.api.createAuthentication.mockReturnValue(boundary.auth);
  boundary.loadApi.mockResolvedValue(boundary.api);
  boundary.loadSite.mockResolvedValue(boundary.site);
  boundary.loadApplication.mockResolvedValue(boundary.application);
  boundary.loadRealtime.mockResolvedValue({ attachRealtimeServer: boundary.attachRealtime });
  boundary.attachRealtime.mockReturnValue({
    close: boundary.closeRealtime,
    notifyDeviceApproval: boundary.notifyDeviceApproval,
    notifySession: boundary.notifySession,
    notifyUser: boundary.notifyUser,
  });
  boundary.closeRealtime.mockResolvedValue(undefined);
  boundary.createGatewayApp.mockReturnValue('synthetic-app');
  boundary.createServer.mockReturnValue(boundary.server);
  boundary.server.once.mockImplementation((name, callback) => boundary.events.set(name, callback));
  boundary.server.close.mockImplementation((callback) => callback());
  vi.spyOn(process, 'once').mockImplementation((name, callback) => {
    boundary.signals.set(String(name), callback as () => void);

    return process;
  });
  vi.spyOn(process, 'off').mockReturnValue(process);
});

afterEach(() => {
  process.exitCode = originalExitCode;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

export { boundary };

export async function start() {
  await import('../../src/main');

  await vi.advanceTimersByTimeAsync(0);
}

export async function stop() {
  boundary.signals.get('SIGTERM')!();

  await vi.advanceTimersByTimeAsync(0);
}
