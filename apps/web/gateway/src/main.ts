#!/usr/bin/env tsx
// @nx-target-name: serve
import { createServer } from 'node:http';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createDatabase, type BackupObjects, type DatabaseResource } from '@visomi-stack/backend-db';
import {
  createMemoryRealtimeTransport,
  createRealtimePublisher,
  createRedisRealtimeTransport,
  createSmtp,
  createMailQueue,
  smtpConfig,
  subscribeRealtime,
  type MailTransport,
  type MailQueueResource,
  type RealtimeRuntime,
} from '@visomi-stack/backend-shared';
import {
  browserAssets,
  createBrowserTelemetry,
  createVisitAnalytics,
  httpConnectionDrainer,
  initializeObservability,
  proxyConfiguration,
} from '@visomi-stack/web-backend-shared';
import { developmentPersistenceDemos } from '@visomi-stack/shared-db';

import packageJson from '../package.json' with { type: 'json' };

import { loadApi } from './api-module';
import type { ApiModule, EmbeddedAuthentication } from './api-module';
import { createGatewayApp } from './app';
import { loadSite } from './site-module';
import { loadApplication } from './application-module';
import { loadRealtime } from './realtime-module';
import { webOrigins, type WebOrigins } from './web-origins';

import { applicationMount, stackVisitPages } from '@visomi-stack/web-shared-observability';

const observability = initializeObservability({
  service: 'web-gateway',
  version: packageJson.version,
  environment: process.env.NODE_ENV,
});
let database: DatabaseResource | undefined;
let backupObjects: BackupObjects | undefined;
let mail: MailTransport | undefined;
let mailQueue: MailQueueResource | undefined;
let auth: EmbeddedAuthentication | undefined;
let realtime: RealtimeRuntime | undefined;
let realtimeTransport = createMemoryRealtimeTransport();
// Give proxies with a 60-second upstream idle timeout time to close first.
const keepAliveTimeout = 65_000;
const server = createServer({ keepAliveTimeout });
const closeHttpConnections = httpConnectionDrainer(server);
let stopping = false;
const browserTelemetry: ReturnType<typeof createBrowserTelemetry>[] = [];
const visitAnalytics: ReturnType<typeof createVisitAnalytics>[] = [];

async function stop(
  exitCode: number,
  reason: 'startup_failed' | 'gateway_configuration_invalid' = 'startup_failed',
): Promise<void> {
  if (stopping) {
    return;
  }

  stopping = true;
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
  const deadline = setTimeout(() => {
    observability.event('runtime.failed', 'shutdown_timeout');
    process.exit(1);
  }, 5000);
  const drain = setTimeout(closeHttpConnections, 3000);

  let listenerClosed = true;

  realtimeTransport.close();

  try {
    if (realtime) {
      await realtime.close();
    } else {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } catch {
    listenerClosed = false;
  }

  clearTimeout(drain);
  let databaseClosed = closeAdapters();

  try {
    await mailQueue?.close();
  } catch {
    databaseClosed = false;
  }

  try {
    await database?.close();
  } catch {
    databaseClosed = false;
  }

  if (!listenerClosed || !databaseClosed) {
    observability.event('runtime.failed', 'shutdown_failed');
  } else if (exitCode) {
    observability.event('runtime.failed', reason);
  } else {
    observability.event('runtime.stopped', 'none');
  }

  const flushed = await observability.shutdown(1000);

  clearTimeout(deadline);
  process.exitCode = flushed && listenerClosed && databaseClosed ? exitCode : 1;
}

function closeAdapters(): boolean {
  try {
    for (const telemetry of browserTelemetry) {
      telemetry.close();
    }
    visitAnalytics.forEach((visits) => visits.close());
    mail?.close();
    backupObjects?.close();

    return true;
  } catch {
    return false;
  }
}

function onSignal(): void {
  void stop(0);
}

process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
server.once('error', () => void stop(1));

const host = process.env.HOST ?? 'localhost';
const port = process.env.PORT === undefined ? 3000 : Number(process.env.PORT);

async function configureAuthentication(api: ApiModule, databaseUrl: string, origins: WebOrigins): Promise<void> {
  if (process.env.REALTIME_REDIS_URL) {
    realtimeTransport = createRedisRealtimeTransport(process.env.REALTIME_REDIS_URL, () =>
      observability.event('runtime.failed'),
    );
  }

  const {
    GOOGLE_AUTH_CLIENT_ID: googleClientId,
    AUTH_TOTP_ENCRYPTION_KEY: totpKey,
    AUTH_ANDROID_PASSKEY_ORIGINS: androidPasskeyOrigins,
  } = process.env;
  const config = api.authConfig({
    origin: origins.mode === 'split' ? origins.auth : origins.site,
    rpId: new URL(origins.mode === 'split' ? origins.auth : origins.site).hostname,
    ...(origins.mode === 'split'
      ? { destinations: { app: origins.app, vault: origins.vault } }
      : { singleOrigin: true as const }),
    secret: process.env.SESSION_SECRET!,
    googleClientId: googleClientId?.length ? googleClientId : undefined,
    ...(origins.mode === 'single' ? { googleClientSecret: process.env['GOOGLE_AUTH_CLIENT_SECRET'] } : {}),
    totpKey: totpKey?.length ? totpKey : undefined,
    nativeAppsJson: process.env['NATIVE_APPS'],
    androidPasskeyOrigins: androidPasskeyOrigins ? androidPasskeyOrigins.split(',') : undefined,
  });

  if (process.env.QUEUE_REDIS_URL) {
    mailQueue = createMailQueue(process.env.QUEUE_REDIS_URL, observability.captureJobContext, () =>
      observability.event('runtime.failed'),
    );
  } else {
    const smtp = smtpConfig(process.env);

    mail = smtp ? createSmtp(smtp) : undefined;
  }

  database = createDatabase(databaseUrl, () => observability.event('runtime.failed'));
  auth = api.createAuthentication({
    database: database.db,
    pool: database.pool,
    config,
    mail,
    mailQueue,
    realtimePublisher: createRealtimePublisher(realtimeTransport),
  });

  await database.pool.query('SELECT 1');
}

function resolveEntry(configured: string | undefined, fallback: string): URL {
  return configured ? pathToFileURL(resolvePath(configured)) : new URL(fallback, import.meta.url);
}

type WebModules = {
  api: ApiModule;
  site: Awaited<ReturnType<typeof loadSite>>;
  angular: Awaited<ReturnType<typeof loadApplication>>;
  authApplication?: Awaited<ReturnType<typeof loadApplication>>;
  vaultApplication?: Awaited<ReturnType<typeof loadApplication>>;
};

async function configureApplication(
  { api, site, angular, authApplication, vaultApplication }: WebModules,
  origin: string,
  origins: WebOrigins,
) {
  const [applicationAssets, siteAssets, authAssets] = await Promise.all([
    browserAssets(angular.clientDirectory, origins.mode === 'single' ? applicationMount : ''),
    site ? browserAssets(site.clientDirectory) : undefined,
    authApplication ? browserAssets(authApplication.clientDirectory) : undefined,
  ]);

  if (stopping) {
    return;
  }

  const siteTelemetry = createBrowserTelemetry({
    observability,
    assets: {
      ...(origins.mode === 'single' ? { 'web-app': applicationAssets } : {}),
      ...(siteAssets ? { 'web-site': siteAssets } : {}),
    },
    origin,
  });

  browserTelemetry.push(siteTelemetry);

  const hostTelemetry = createHostTelemetry(origins, applicationAssets, authAssets);

  const exampleHarness = developmentPersistenceDemos(process.env);

  backupObjects = api.exampleApiVersion === 1 ? api.createBackupObjects?.(process.env) : undefined;

  return createGatewayApp({
    ...configureVisits(origin, origins.mode === 'split' ? origins.app : undefined, database?.pool),
    ...(exampleHarness ? { exampleHarness } : {}),
    ...(backupObjects ? { backupObjects } : {}),
    api,
    site,
    database: database?.db,
    application: angular,
    origins,
    authApplication,
    vaultApplication,
    hostTelemetry,
    auth,
    observability,
    staticDirectory: process.env.STATIC_ASSETS_PATH
      ? resolvePath(process.env.STATIC_ASSETS_PATH)
      : fileURLToPath(new URL('./static/', import.meta.url)),
    browserTelemetry: siteTelemetry,
    ...proxyConfiguration(process.env.AUTH_TRUST_PROXY),
  });
}

function configureVisits(
  origin: string,
  appOrigin: string | undefined,
  pool: Parameters<typeof createVisitAnalytics>[0]['pool'],
) {
  const visitOptions = {
    enabled: true,
    pool,
    site: 'visomi-stack',
  };
  const visits = createVisitAnalytics({
    ...visitOptions,
    origin,
    pages: appOrigin ? stackVisitPages.filter((page) => !page.startsWith('app-')) : stackVisitPages,
  });
  const appVisits = appOrigin
    ? createVisitAnalytics({
        ...visitOptions,
        origin: appOrigin,
        pages: stackVisitPages.filter((page) => page.startsWith('app-')),
      })
    : undefined;

  visitAnalytics.push(visits);

  if (appVisits) {
    visitAnalytics.push(appVisits);
  }

  return { visits, appVisits };
}

function createHostTelemetry(
  origins: WebOrigins,
  applicationAssets: Awaited<ReturnType<typeof browserAssets>>,
  authAssets: Awaited<ReturnType<typeof browserAssets>> | undefined,
) {
  if (origins.mode !== 'split' || !authAssets) {
    return undefined;
  }

  const appTelemetry = createBrowserTelemetry({
    observability,
    assets: { 'web-app': applicationAssets },
    origin: origins.app,
  });
  const authTelemetry = createBrowserTelemetry({
    observability,
    assets: { 'web-app': authAssets },
    origin: origins.auth,
  });

  browserTelemetry.push(appTelemetry, authTelemetry);

  return { app: appTelemetry, auth: authTelemetry };
}

async function configureRealtime(
  access: NonNullable<EmbeddedAuthentication['realtime']>,
  origins: WebOrigins,
): Promise<void> {
  const module = await loadRealtime(new URL('../realtime/app.js', import.meta.url));

  if (stopping) {
    return;
  }

  realtime = module.attachRealtimeServer(
    server,
    origins.mode === 'split' ? { ...access, vaultOrigin: origins.vault } : { ...access, singleOrigin: true },
  );

  await subscribeRealtime(realtimeTransport, realtime);
}

async function loadWebModules(split: boolean): Promise<WebModules> {
  const entry = resolveEntry(process.env.API_APP_PATH, '../api/app.js');
  const siteEntry = resolveEntry(process.env.SITE_APP_PATH, '../site/server/entry.mjs');
  const applicationEntry = resolveEntry(process.env.APPLICATION_APP_PATH, '../app/server/server.mjs');
  const [api, site, angular, authApplication, vaultApplication] = await Promise.all([
    loadApi(entry),
    loadSite(siteEntry),
    loadApplication(applicationEntry),
    split ? loadApplication(resolveEntry(process.env.AUTH_APP_PATH, '../auth/server/server.mjs')) : undefined,
    split ? loadApplication(resolveEntry(process.env.VAULT_APP_PATH, '../vault/server/server.mjs')) : undefined,
  ]);

  return { api, site, angular, authApplication, vaultApplication };
}

async function bootstrap() {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('gateway_configuration_invalid');
  }

  const origins = webOrigins(process.env, port);
  const origin = origins.site;

  const modules = await loadWebModules(origins.mode === 'split');

  if (stopping) {
    return;
  }

  if (process.env.DATABASE_URL) {
    await configureAuthentication(modules.api, process.env.DATABASE_URL, origins);
  }

  if (stopping) {
    return;
  }

  const application = await configureApplication(modules, origin, origins);

  if (!application || stopping) {
    return;
  }

  server.on('request', application);

  if (auth?.realtime) {
    await configureRealtime(auth.realtime, origins);
  }

  if (stopping) {
    return;
  }

  server.listen(port, host, () => {
    observability.event('runtime.started');

    if (process.env.NX_READY_SIGNAL_SOCKET) {
      // Nx readiness is optional for standalone execution.
      signalReadiness().catch(() => undefined);
    }
  });
}

void bootstrap().catch((error: unknown) => {
  if (stopping) {
    return;
  }

  const code =
    error instanceof Error && error.message === 'gateway_configuration_invalid'
      ? 'gateway_configuration_invalid'
      : 'startup_failed';

  void stop(1, code);
});

async function signalReadiness(): Promise<void> {
  const { emitReadySignal } = await import('@nx/js/ready-signal');

  emitReadySignal(server);
}
