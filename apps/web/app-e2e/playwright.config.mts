import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { workspaceRoot } from '@nx/devkit';
import { nxE2EPreset } from '@nx/playwright/preset';
import { defineConfig, devices } from '@playwright/test';

import { localSingleWebOrigin, localWebOrigins } from '../../../libs/development/testing/src/loopback-origins.cjs';
import { playwrightPortCheck, resolvePorts } from '../../../libs/development/testing/src/lib/ports.cjs';

const { ports } = resolvePorts();
const appOrigin = `http://127.0.0.1:${ports.e2eApp}`;
const gatewayHosts = localWebOrigins(ports.e2eAppGateway);
const authHosts = localWebOrigins(ports.e2eAuth);

const foundations = defineConfig({
  ...nxE2EPreset(import.meta.dirname, { testDir: './src' }),
  use: { baseURL: appOrigin, trace: 'off' },
  webServer: [
    playwrightPortCheck('e2eApp', 'e2eAppGateway'),
    {
      command: 'node dist/apps/web/app/server/standalone.mjs',
      url: `${appOrigin}/en/foundations`,
      cwd: workspaceRoot,
      env: {
        HOST: '127.0.0.1',
        PORT: String(ports.e2eApp),
        NODE_ENV: 'test',
      },
      reuseExistingServer: false,
    },
    {
      command: 'node dist/apps/web/gateway/main.js',
      url: `${gatewayHosts.APP_ORIGIN}/healthz`,
      cwd: workspaceRoot,
      env: {
        HOST: '127.0.0.1',
        PORT: String(ports.e2eAppGateway),
        NODE_ENV: 'test',
        DATABASE_URL: '',
        API_APP_PATH: '',
        SITE_APP_PATH: '',
        APPLICATION_APP_PATH: '',
        ...gatewayHosts,
      },
      reuseExistingServer: false,
    },
  ],
  projects: [
    { name: 'angular-chromium', metadata: { application: 'angular' }, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'gateway-angular-chromium',
      metadata: { application: 'angular' },
      use: { ...devices['Desktop Chrome'], baseURL: gatewayHosts.APP_ORIGIN },
    },
  ],
});

const authMode = process.env['E2E_AUTH'];
const single = authMode === 'single';
const inventory = authMode === 'inventory';
const windows = process.platform === 'win32';
const pushSpec = '**/push-notifications.auth.spec.ts';
const singleSpecs = ['**/single/*.spec.ts', pushSpec];
const singleOrigin = localSingleWebOrigin(ports.e2eAuthSingle).SITE_ORIGIN;

if (authMode === 'true' || single || inventory) {
  const temporaryRoot = join(workspaceRoot, 'tmp/auth-ui-e2e');

  mkdirSync(temporaryRoot, { recursive: true });
  process.env['E2E_TELEMETRY_DIR'] ??= mkdtempSync(join(temporaryRoot, 'run-'));
}

export default defineConfig(
  authMode === 'true' || single || inventory
    ? {
        ...nxE2EPreset(import.meta.dirname, { testDir: './auth' }),
        outputDir: join(
          workspaceRoot,
          'dist/.playwright/apps/web/app-e2e',
          single ? 'auth-single-output' : 'auth-output',
        ),
        workers: 3,
        timeout: 60000,
        use: { baseURL: authHosts.APP_ORIGIN, trace: 'off' },
        // Playwright only supports graceful webServer signals on Unix.
        ...(windows ? { globalTeardown: './auth/support/teardown.ts' } : {}),
        webServer: inventory
          ? []
          : [
              single
                ? playwrightPortCheck('e2eAuthSingle', 'e2eAuthSingleWithoutSecret')
                : playwrightPortCheck('e2eAuth', 'e2eAuthGoogle'),
              {
                // Keep the fixture owner as the process Playwright waits for on shutdown.
                command: `${windows ? '' : 'exec '}node --import tsx apps/web/app-e2e/auth/support/serve.ts`,
                wait: { stdout: /^Auth gateways available\.$/m },
                cwd: workspaceRoot,
                timeout: 120000,
                reuseExistingServer: false,
                gracefulShutdown: { signal: 'SIGTERM', timeout: 30_000 },
                env: {
                  E2E_TELEMETRY_DIR: process.env['E2E_TELEMETRY_DIR']!,
                  E2E_AUTH: authMode,
                  TSX_TSCONFIG_PATH: 'apps/web/app-e2e/tsconfig.json',
                  ...(process.env['TEST_COMPOSE_CLI'] ? { TEST_COMPOSE_CLI: process.env['TEST_COMPOSE_CLI'] } : {}),
                },
              },
            ],
        projects: [
          ...(single
            ? []
            : [
                { name: 'auth-chromium', testMatch: '**/*.auth.spec.ts', use: { ...devices['Desktop Chrome'] } },
                {
                  name: 'auth-firefox',
                  testMatch: '**/*.auth.spec.ts',
                  testIgnore: [
                    pushSpec,
                    '**/passkeys.auth.spec.ts',
                    '**/persistence.auth.spec.ts',
                    '**/persistence-pairing.auth.spec.ts',
                  ],
                  use: { ...devices['Desktop Firefox'] },
                },
                {
                  name: 'auth-webkit',
                  testMatch: '**/*.auth.spec.ts',
                  testIgnore: [
                    pushSpec,
                    '**/passkeys.auth.spec.ts',
                    '**/persistence.auth.spec.ts',
                    '**/persistence-pairing.auth.spec.ts',
                  ],
                  use: { ...devices['Desktop Safari'] },
                },
              ]),
          ...(single || inventory
            ? [
                {
                  name: 'single-chromium',
                  testMatch: singleSpecs,
                  use: { ...devices['Desktop Chrome'], baseURL: singleOrigin },
                },
                {
                  name: 'single-firefox',
                  testMatch: singleSpecs,
                  testIgnore: ['**/vault-passkey.spec.ts', pushSpec],
                  use: { ...devices['Desktop Firefox'], baseURL: singleOrigin },
                },
                {
                  name: 'single-webkit',
                  testMatch: singleSpecs,
                  testIgnore: ['**/vault-passkey.spec.ts', pushSpec],
                  use: { ...devices['Desktop Safari'], baseURL: singleOrigin },
                },
              ]
            : []),
        ],
      }
    : foundations,
);
