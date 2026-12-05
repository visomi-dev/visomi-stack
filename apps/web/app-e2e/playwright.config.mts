import { mkdtempSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { workspaceRoot } from '@nx/devkit';
import { nxE2EPreset } from '@nx/playwright/preset';
import { defineConfig, devices } from '@playwright/test';

import { playwrightPortCheck, resolvePorts } from '../../../libs/development/testing/src/lib/ports.cjs';
import { runner, serverCommand } from '../../../tools/e2e-impact/pilot/config.mjs';

const { ports } = resolvePorts();
const appOrigin = `http://127.0.0.1:${ports.e2eApp}`;
const gatewayOrigin = `http://127.0.0.1:${ports.e2eAppGateway}`;
const authOrigin = `http://localhost:${ports.e2eAuth}`;

const foundations = defineConfig({
  ...nxE2EPreset(import.meta.dirname, { testDir: './src' }),
  ...runner,
  use: { baseURL: appOrigin, trace: 'off' },
  webServer: [
    playwrightPortCheck('e2eApp', 'e2eAppGateway'),
    {
      command: serverCommand('standalone', 'dist/apps/web/app/server/standalone.mjs'),
      url: `${appOrigin}/app/en/`,
      cwd: workspaceRoot,
      env: {
        HOST: '127.0.0.1',
        PORT: String(ports.e2eApp),
        NODE_ENV: 'test',
      },
      reuseExistingServer: false,
    },
    {
      command: serverCommand('foundation-gateway', 'dist/apps/web/gateway/main.js'),
      url: `${gatewayOrigin}/api/`,
      cwd: workspaceRoot,
      env: {
        HOST: '127.0.0.1',
        PORT: String(ports.e2eAppGateway),
        NODE_ENV: 'test',
        DATABASE_URL: '',
        API_APP_PATH: '',
        SITE_APP_PATH: '',
        APPLICATION_APP_PATH: '',
        AUTH_ORIGIN: gatewayOrigin,
      },
      reuseExistingServer: false,
    },
  ],
  projects: [
    { name: 'angular-chromium', metadata: { application: 'angular' }, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'gateway-angular-chromium',
      metadata: { application: 'angular' },
      use: { ...devices['Desktop Chrome'], baseURL: gatewayOrigin },
    },
  ],
});

const authMode = process.env['E2E_AUTH'] === 'true';

if (authMode) {
  const temporaryRoot = join(workspaceRoot, 'tmp/auth-ui-e2e');

  mkdirSync(temporaryRoot, { recursive: true });
  process.env['E2E_TELEMETRY_DIR'] ??= mkdtempSync(join(temporaryRoot, 'run-'));
}

export default defineConfig(
  authMode
    ? {
        ...nxE2EPreset(import.meta.dirname, { testDir: './auth' }),
        testMatch: '**/*.auth.spec.ts',
        outputDir: join(workspaceRoot, 'dist/.playwright/apps/web/app-e2e/auth-output'),
        workers: 1,
        ...runner,
        timeout: 60000,
        use: { baseURL: authOrigin, trace: 'off' },
        globalTeardown: './auth/support/teardown.ts',
        webServer: [
          playwrightPortCheck('e2eAuth'),
          {
            command: 'pnpm exec tsx --tsconfig apps/web/app-e2e/tsconfig.json apps/web/app-e2e/auth/support/serve.ts',
            url: `${authOrigin}/api/`,
            cwd: workspaceRoot,
            timeout: 120000,
            reuseExistingServer: false,
            gracefulShutdown: { signal: 'SIGTERM', timeout: 30_000 },
            env: {
              E2E_TELEMETRY_DIR: process.env['E2E_TELEMETRY_DIR']!,
              ...(process.env['TEST_COMPOSE_CLI'] ? { TEST_COMPOSE_CLI: process.env['TEST_COMPOSE_CLI'] } : {}),
            },
          },
        ],
        projects: [
          { name: 'auth-chromium', use: { ...devices['Desktop Chrome'] } },
          {
            name: 'auth-firefox',
            testIgnore: ['**/passkeys.auth.spec.ts', '**/persistence.auth.spec.ts'],
            use: { ...devices['Desktop Firefox'] },
          },
          {
            name: 'auth-webkit',
            testIgnore: ['**/passkeys.auth.spec.ts', '**/persistence.auth.spec.ts'],
            use: { ...devices['Desktop Safari'] },
          },
        ],
      }
    : foundations,
);
