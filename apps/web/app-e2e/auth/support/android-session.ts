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
import { chromium, expect, type Browser, type Locator, type Page } from '@playwright/test';

import { password, saveRecoveryWords, signup, vaultPage, vaultUnlockUrl } from './fixtures';
import { localPin, pin, saveVaultNote, setUpVaultWithPin } from './vault-recovery-setup';

const exec = promisify(execFile);
const fixturePort = 'tcp:8766';
const chromePackage = 'com.android.chrome';
const chromeCommandLine = '/data/local/tmp/chrome-command-line';

const beforeEdit = 'Synthetic note created on the web';
const afterEdit = 'Synthetic note edited on Android';

async function seedAccount(browser: Browser) {
  const context = await browser.newContext();

  try {
    const page = await context.newPage();
    const email = await signup(page);

    return email;
  } finally {
    await context.close();
  }
}

function vaultVerificationFacts(editor: Locator) {
  return editor
    .evaluateAll(
      ([field], { before, after }) => {
        const value = field instanceof HTMLTextAreaElement ? field.value : undefined;
        let note = 'other';

        if (value === undefined) {
          note = 'missing';
        } else if (value === before) {
          note = 'before';
        } else if (value === after) {
          note = 'after';
        }

        const status = document.querySelector('app-vault-sync-indicator [role="status"]')?.textContent?.trim();
        const knownStatuses = [
          'Syncing Vault…',
          'Vault synced',
          'Vault sync failed',
          'Waiting for backup',
          'Vault offline',
        ];

        return { note, sync: status && knownStatuses.includes(status) ? status : 'unknown' };
      },
      { before: beforeEdit, after: afterEdit },
    )
    .catch(() => ({ note: 'unavailable', sync: 'unavailable' }));
}

async function verifyVault(page: Page, workspace: string): Promise<void> {
  const editor = page.getByLabel('Your note', { exact: true });
  const unlockUrl = vaultUnlockUrl(workspace);
  let stage = 'reload';

  try {
    await page.reload();

    stage = 'unlock-url';

    await expect(page).toHaveURL(unlockUrl);

    stage = 'enter-pin';

    await localPin(page).fill(pin);

    stage = 'edited-note';

    await expect(editor).toHaveValue(afterEdit);
  } catch {
    const facts = await vaultVerificationFacts(editor);
    const details = JSON.stringify({ ...facts, atUnlockUrl: page.url() === unlockUrl });

    process.stderr.write(`Android vault web verification failed at ${stage}. ${details}\n`);

    throw new Error('android_vault_web_verification_failed');
  }
}

async function seedVault(browser: Browser, origin: string) {
  const page = await browser.newPage();
  const email = await signup(page);

  await page.goto(vaultPage('/en/'));

  await setUpVaultWithPin(page, 'Set up my vault');

  const words = await saveRecoveryWords(page);

  await saveVaultNote(page, beforeEdit);

  const url = page.url();
  const cookies = await page.context().cookies(origin);
  const session = cookies.find(({ name }) => name === 'visomi.sid' || name === 'visomi.auth');

  if (!session || session.expires <= 0) {
    throw new Error('android_vault_fixture_session_unavailable');
  }

  return {
    fixture: {
      origin,
      email,
      words,
      beforeEdit,
      afterEdit,
      session: `${Math.floor(session.expires * 1000)}\n${session.name}=${session.value}`,
    },
    verify: () => verifyVault(page, url),
  };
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
  let browser: Browser | undefined;
  let vault: Awaited<ReturnType<typeof seedVault>> | undefined;
  let chromeSetupStarted = false;
  const fixtures = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/json');

    if (request.method === 'GET' && request.url === '/account' && email) {
      response.end(JSON.stringify({ origin, email, password }));
    } else if (request.method === 'GET' && request.url === '/vault' && vault) {
      response.end(JSON.stringify(vault.fixture));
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

    const activeBrowser = await chromium.launch();

    browser = activeBrowser;

    const account = await seedAccount(activeBrowser);
    const seededVault = await seedVault(activeBrowser, origin);

    email = account;
    vault = seededVault;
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

    await seededVault.verify();
  } finally {
    fixtures.close();
    lines.close();
    gateway.kill();

    await Promise.allSettled([
      stopped,
      browser?.close(),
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
  process.stderr.write('Android session or vault E2E failed.\n');
  process.exitCode = 1;
});
