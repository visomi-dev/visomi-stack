import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { workspaceRoot } from '@nx/devkit';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { runTestCompose, testPostgres } from '@visomi-stack/dev-testing/postgres';
import { testBackupS3 } from '@visomi-stack/dev-testing/s3';
import { localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';

const noop = () => undefined;

async function serve(): Promise<void> {
  const directory = process.env['E2E_TELEMETRY_DIR'];

  if (!directory) {
    throw new Error('isolated_auth_directory_required');
  }

  const { ports } = resolvePorts();
  const controller = new AbortController();
  let postgres: Awaited<ReturnType<typeof testPostgres>> | undefined;
  let child: ChildProcess | undefined;
  let childExited: Promise<void> | undefined;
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
    const result1 = await testPostgres(join(directory, 'postgres.json'), 'web-gateway', controller.signal);

    postgres = result1;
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
      'dist/apps/web/gateway/main.js',
    ];

    controller.signal.throwIfAborted();
    stage = 'gateway';
    child = spawn(process.execPath, gatewayArgs, {
      cwd: workspaceRoot,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        NODE_ENV: 'test',
        E2E_TELEMETRY_ISOLATION: 'true',
        HOST: '127.0.0.1',
        PORT: String(ports.e2eAuth),
        DATABASE_URL: postgres.url,
        REALTIME_REDIS_URL: '',
        ...localWebOrigins(ports.e2eAuth),
        SESSION_SECRET: 'synthetic-auth-ui-session-secret-32-bytes',
        AUTH_TRUST_PROXY: '127.0.0.1',
        GOOGLE_AUTH_CLIENT_ID: '',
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
    childExited = new Promise<void>((resolve) => {
      child!.once('exit', () => resolve());
      child!.once('error', () => resolve());
    });

    await Promise.race([stopped, childExited]);
  } catch {
    process.stderr.write(`isolated_auth_ui_fixture_failed (${stage})\n`);
    process.exitCode = 1;
  } finally {
    try {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }

      await childExited;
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
void serve().catch(() => {
  process.stderr.write('isolated_auth_ui_startup_failed\n');
  process.exitCode = 1;
});
