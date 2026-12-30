import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

import { readMailCode } from '@visomi-stack/dev-testing';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { chromium } from '@playwright/test';

import { password, signup } from './fixtures';

const exec = promisify(execFile);
const fixturePort = 'tcp:8766';
const chromePackage = 'com.android.chrome';
const chromeCommandLine = '/data/local/tmp/chrome-command-line';

async function seedAccount() {
  const browser = await chromium.launch();

  try {
    const page = await browser.newPage();
    const email = await signup(page);

    return email;
  } finally {
    await browser.close();
  }
}

async function run() {
  const directory = await mkdtemp(join(tmpdir(), 'visomi-android-auth-'));
  const { e2eAuthSingle: port } = resolvePorts().ports;
  const origin = `http://127.0.0.1:${port}`;
  const gatewayPort = `tcp:${port}`;
  const controller = new AbortController();
  const stop = () => controller.abort();

  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  process.env['E2E_AUTH'] = 'android';
  process.env['E2E_TELEMETRY_DIR'] = directory;
  const gateway = spawn(process.execPath, ['--import', 'tsx', 'apps/web/app-e2e/auth/support/serve.ts'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const stopped = new Promise<void>((resolve) => {
    gateway.once('error', () => resolve());
    gateway.once('close', () => resolve());
  });
  const lines = createInterface({ input: gateway.stdout });
  let email: string | undefined;
  let chromeSetupStarted = false;
  const fixtures = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');

    if (request.method === 'GET' && request.url === '/account' && email) {
      response.end(JSON.stringify({ origin, email, password }));
    } else if (request.method === 'GET' && request.url === '/code' && email) {
      void readMailCode(email, 'Confirm your sign-in').then(
        (code) => response.end(JSON.stringify({ code })),
        () => response.writeHead(503).end(),
      );
    } else {
      response.writeHead(404).end();
    }
  });

  try {
    const readiness = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);

    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(new Error('android_gateway_startup_timeout'));

      readiness.addEventListener('abort', abort, { once: true });
      lines.on('line', (line) => {
        if (line !== 'Auth gateways available.') {
          return;
        }

        readiness.removeEventListener('abort', abort);
        resolve();
      });
      void stopped.then(abort);
    });

    const account = await seedAccount();

    email = account;
    fixtures.listen(0, '127.0.0.1');

    await once(fixtures, 'listening', { signal: controller.signal });

    const address = fixtures.address();

    if (!address || typeof address === 'string') {
      throw new Error('android_auth_fixture_port_unavailable');
    }

    await exec('adb', ['reverse', gatewayPort, gatewayPort]);

    await exec('adb', ['reverse', fixturePort, `tcp:${address.port}`]);

    chromeSetupStarted = true;

    await exec('adb', [
      'shell',
      [
        // Hide preinstalled app ANR dialogs that could cover our UI. A hang in our app still fails the UI wait.
        'settings put global hide_error_dialogs 1',
        // Fit the sign-in form at phone dimensions with fewer pixels to render.
        'wm size 412x915',
        'wm density 160',
        `am set-debug-app --persistent ${chromePackage}`,
        `echo '_ --disable-fre --no-default-browser-check --no-first-run' > ${chromeCommandLine}`,
        `pm grant ${chromePackage} android.permission.POST_NOTIFICATIONS`,
        `am force-stop ${chromePackage}`,
      ].join(' && '),
    ]);

    const tests = spawn('pnpm', ['nx', 'run', 'android-app-e2e:e2e'], {
      stdio: 'inherit',
      env: { ...process.env, ORG_GRADLE_PROJECT_androidDebugOrigin: origin },
      signal: controller.signal,
    });
    const [status] = await once(tests, 'close');

    if (status !== 0) {
      throw new Error('android_session_tests_failed');
    }
  } finally {
    fixtures.close();
    lines.close();
    gateway.kill();

    await Promise.allSettled([
      stopped,
      exec('adb', ['reverse', '--remove', fixturePort]),
      exec('adb', ['reverse', '--remove', gatewayPort]),
      ...(chromeSetupStarted
        ? [
            exec('adb', [
              'shell',
              `am clear-debug-app; rm -f ${chromeCommandLine}; am force-stop ${chromePackage}; ` +
                'wm size reset; wm density reset; settings delete global hide_error_dialogs',
            ]),
          ]
        : []),
    ]);

    await rm(directory, { recursive: true, force: true });

    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

void run().catch(() => {
  process.stderr.write('Android browser-session E2E failed.\n');
  process.exitCode = 1;
});
