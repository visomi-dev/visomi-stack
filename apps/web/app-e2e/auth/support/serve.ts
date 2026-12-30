import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { generateVAPIDKeys } from 'web-push';
import { workspaceRoot } from '@nx/devkit';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { runTestCompose, testPostgres } from '@visomi-stack/dev-testing/postgres';
import { testBackupS3 } from '@visomi-stack/dev-testing/s3';
import { localSingleWebOrigin, localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';

const noop = () => undefined;
const android = process.env['E2E_AUTH'] === 'android';
const single = android || process.env['E2E_AUTH'] === 'single';

async function waitForGateway(port: number, signal: AbortSignal): Promise<void> {
  const origin = single ? gatewayOrigins(port).SITE_ORIGIN : localWebOrigins(port).APP_ORIGIN;
  const url = `${origin}/healthz`;

  while (!signal.aborted) {
    try {
      const response = await fetch(url, { signal });

      await response.body?.cancel();

      if (response.ok) {
        return;
      }
    } catch {
      signal.throwIfAborted();
    }

    await setTimeout(100, undefined, { signal });
  }
}

async function serve(): Promise<void> {
  const directory = process.env['E2E_TELEMETRY_DIR'];

  if (!directory) {
    throw new Error('isolated_auth_directory_required');
  }

  const { ports } = resolvePorts();
  const controller = new AbortController();
  let postgres: Awaited<ReturnType<typeof testPostgres>> | undefined;
  const children: ChildProcess[] = [];
  const exits: Promise<void>[] = [];
  let stage = 'postgres';
  let resolveStopped: () => void = noop;
  const stopped = new Promise<void>((resolve) => {
    resolveStopped = resolve;
  });
  const stop = () => {
    controller.abort();
    resolveStopped();
  };

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  try {
    const database = await testPostgres(join(directory, 'postgres.json'), 'web-gateway', controller.signal);

    postgres = database;
    controller.signal.throwIfAborted();
    stage = 'object_storage';
    const s3 = await testBackupS3(postgres.compose, controller.signal);

    controller.signal.throwIfAborted();

    await writeFile(join(directory, 's3.json'), JSON.stringify({ endpoint: s3.endpoint }));

    await writeFile(join(directory, 'database.json'), JSON.stringify({ url: postgres.url }));

    stage = 'mail_and_telemetry';

    // Complete Compose startup before the fixture owner starts teardown.
    await runTestCompose(postgres.compose, ['up', '-d', 'auth-ui-fixtures']);

    stage = 'published_ports';

    const [smtpPort, otlpPort] = await Promise.all(
      [2525, 4318].map(async (port) => {
        const { stdout } = await runTestCompose(
          postgres!.compose,
          ['port', 'auth-ui-fixtures', String(port)],
          controller.signal,
        );
        const bound = /^(?:127\.0\.0\.1:)?(\d+)$/.exec(stdout.trim())?.[1];

        if (!bound) {
          throw new Error('auth_ui_fixture_port_unavailable');
        }

        return bound;
      }),
    );
    const authorization = `Basic ${Buffer.from('gateway:synthetic-auth-ui-receiver').toString('base64')}`;

    const gatewayArgs = [
      '--import',
      './apps/web/app-e2e/auth/support/s3-virtual-host.ts',
      ...(single && !android ? ['--import', './apps/web/app-e2e/auth/support/google-redirect-provider.ts'] : []),
      'dist/apps/web/gateway/main.js',
    ];

    controller.signal.throwIfAborted();
    stage = 'gateway';
    const keys = generateVAPIDKeys();
    const inherited = { ...process.env };

    delete inherited['WEB_PUSH_PUBLIC_KEY'];
    delete inherited['WEB_PUSH_PRIVATE_KEY'];
    delete inherited['WEB_PUSH_SUBJECT'];

    const launch = (port: number, googleClientId: string, googleClientSecret = '', push = false) =>
      spawn(process.execPath, gatewayArgs, {
        cwd: workspaceRoot,
        stdio: 'inherit',
        env: {
          ...inherited,
          ...(push
            ? {
                WEB_PUSH_PUBLIC_KEY: keys.publicKey,
                WEB_PUSH_PRIVATE_KEY: keys.privateKey,
                WEB_PUSH_SUBJECT: 'mailto:push@example.test',
              }
            : {}),
          NODE_OPTIONS: '',
          NODE_ENV: 'test',
          E2E_TELEMETRY_ISOLATION: 'true',
          HOST: '127.0.0.1',
          PORT: String(port),
          DATABASE_URL: database.url,
          REALTIME_REDIS_URL: '',
          NATIVE_APPS: JSON.stringify([
            { id: 'desktop', name: 'Visomi Desktop', returnUrls: ['https://native-return.example.test/auth/return'] },
            ...(android
              ? [{ id: 'android', name: 'Visomi Stack', returnUrls: ['dev.visomi.stack:/auth/return'] }]
              : []),
          ]),
          SESSION_SECRET: 'synthetic-auth-ui-session-secret-32-bytes',
          ...gatewayOrigins(port),
          AUTH_TRUST_PROXY: '127.0.0.1',
          GOOGLE_AUTH_CLIENT_ID: googleClientId,
          GOOGLE_AUTH_CLIENT_SECRET: googleClientSecret,
          AUTH_TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'),
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: String(smtpPort),
          SMTP_FROM: 'auth@example.test',
          SMTP_ALLOW_INSECURE_LOCAL: 'true',
          SMTP_SECURE: 'false',
          SMTP_USER: '',
          SMTP_PASSWORD: '',
          PERSISTENCE_EXAMPLE: 'true',
          PERSISTENCE_DEMOS: 'true',
          ...s3.environment,
          PRIVATE_S3_ENDPOINT: 'https://t3.storageapi.dev',
          API_APP_PATH: '',
          SITE_APP_PATH: '',
          APPLICATION_APP_PATH: '',
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${otlpPort}`,
          OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
          OTEL_EXPORTER_OTLP_HEADERS: `authorization=${encodeURIComponent(authorization)}`,
          OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: '',
          OTEL_EXPORTER_OTLP_TRACES_HEADERS: '',
          OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: '',
          JAEGER_QUERY_URL: `http://127.0.0.1:${otlpPort}`,
          JAEGER_QUERY_USERNAME: '',
          JAEGER_QUERY_PASSWORD: '',
        },
      });

    const [main, secondary] = single
      ? [ports.e2eAuthSingle, ports.e2eAuthSingleWithoutSecret]
      : [ports.e2eAuth, ports.e2eAuthGoogle];
    const gatewayPorts = android ? [main] : [main, secondary];
    const google = single && !android;
    const gateways = [launch(main, google ? 'synthetic-client' : '', google ? 'synthetic-secret' : '', true)];

    if (!android) {
      gateways.push(launch(secondary, 'synthetic-client'));
    }

    for (const child of gateways) {
      children.push(child);
      exits.push(
        new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
          child.once('error', () => resolve());
        }),
      );
    }

    const ready = Promise.all(gatewayPorts.map((port) => waitForGateway(port, controller.signal))).then(() => {
      process.stdout.write('Auth gateways available.\n');
    });

    await Promise.race([ready, stopped, ...exits]);

    await Promise.race([stopped, ...exits]);
  } catch {
    if (!controller.signal.aborted) {
      process.stderr.write(`isolated_auth_ui_fixture_failed (${stage})\n`);
      process.exitCode = 1;
    }
  } finally {
    controller.abort();

    try {
      const running = children.filter((child) => child.pid && child.exitCode === null && child.signalCode === null);

      for (const child of running) {
        child.kill('SIGTERM');
      }

      await Promise.all(exits);
    } finally {
      try {
        await postgres?.stop();
      } finally {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      }
    }
  }
}

function gatewayOrigins(port: number) {
  const split = localWebOrigins(port);

  if (!single) {
    return { ...split, REDIRECT_AUTH_ORIGIN: '', REDIRECT_APP_ORIGIN: '', REDIRECT_VAULT_ORIGIN: '' };
  }

  return {
    ...(android ? { SITE_ORIGIN: `http://127.0.0.1:${port}` } : localSingleWebOrigin(port)),
    AUTH_ORIGIN: '',
    APP_ORIGIN: '',
    VAULT_ORIGIN: '',
    REDIRECT_AUTH_ORIGIN: split.AUTH_ORIGIN,
    REDIRECT_APP_ORIGIN: split.APP_ORIGIN,
    REDIRECT_VAULT_ORIGIN: split.VAULT_ORIGIN,
  };
}
void serve().catch(() => {
  process.stderr.write('isolated_auth_ui_startup_failed\n');
  process.exitCode = 1;
});
