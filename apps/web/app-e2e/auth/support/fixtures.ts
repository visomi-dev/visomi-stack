import { randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  expect,
  test as base,
  type BrowserContext,
  type ConsoleMessage,
  type Locator,
  type Page,
} from '@playwright/test';
import { Pool } from 'pg';
import { readMailCode } from '@visomi-stack/dev-testing';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { localSingleWebOrigin, localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';

import {
  applicationMount,
  authSegment,
  browserConsentKey,
  vaultSegment,
  type BrowserActivity,
} from '@visomi-stack/web-shared-observability';

export { expect } from '@playwright/test';

export const password = 'Synthetic private password 42!';
let clientSequence = 0;

// Give each synthetic client its own /56 because the SSR limiter groups IPv6 addresses.
export function authClientHeaders(): Record<string, string> {
  const worker = (test.info().workerIndex * 256).toString(16);
  const client = (++clientSequence).toString(16);

  return { 'x-forwarded-for': `2001:db8:${client}:${worker}::1` };
}

export function address(): string {
  return `${randomUUID()}@example.test`;
}

export async function isolatedPool(): Promise<Pool> {
  const directory = process.env['E2E_TELEMETRY_DIR']!;
  const result1 = await readFile(join(directory, 'database.json'), 'utf8');
  const value = JSON.parse(result1) as { url: string };
  const url = new URL(value.url);

  if (url.hostname !== '127.0.0.1' || url.pathname !== '/visomi_auth_test' || url.username !== 'visomi_test') {
    throw new Error('isolated_database_required');
  }

  return new Pool({ connectionString: url.toString() });
}

export async function setAccountRole(email: string, role: 'user' | 'admin'): Promise<void> {
  const pool = await isolatedPool();

  try {
    const result = await pool.query(
      'UPDATE auth_users SET role = $1 WHERE email = $2 AND email_verified_at IS NOT NULL',
      [role, email],
    );

    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

export async function expireVaultPairing(requestId: string): Promise<void> {
  const pool = await isolatedPool();

  try {
    const result = await pool.query(
      'UPDATE vault_key_challenges SET expires_at = now() WHERE id = $1 AND consumed_at IS NULL',
      [requestId],
    );

    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

export async function expireEmailVerification(email: string): Promise<void> {
  const pool = await isolatedPool();

  try {
    const result = await pool.query(
      "UPDATE auth_flows SET expires_at = now() - interval '1 second' WHERE email = $1 AND purpose = 'email_verify' AND consumed_at IS NULL",
      [email],
    );

    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

export async function expireAuthentication(email: string, multipleSessions = false): Promise<void> {
  const pool = await isolatedPool();

  try {
    const result = await pool.query(
      "UPDATE auth_sessions SET sess = jsonb_set(sess, '{passport,user,authenticatedAt}', to_jsonb($1::bigint)) WHERE sess->'passport'->'user'->>'id' = (SELECT id::text FROM auth_users WHERE email = $2) AND revoked_at IS NULL",
      [Date.now() - 600000, email],
    );

    if (multipleSessions) {
      expect(result.rowCount).toBeGreaterThan(0);
    } else {
      expect(result.rowCount).toBe(1);
    }
  } finally {
    await pool.end();
  }
}

export async function saveRecoveryWords(page: Page): Promise<string> {
  const words = page.locator('[data-vault-recovery-words] li');

  await expect(words).toHaveCount(12, { timeout: 45_000 });

  const text = await words.allTextContents();
  const phrase = text.map((word) => word.trim()).join(' ');
  const confirm = page.getByRole('button', { name: 'Confirm vault backup', exact: true });

  await expect(confirm).toBeDisabled();

  await page.getByRole('checkbox', { name: 'I saved all 12 words', exact: true }).check();

  await confirm.click();

  return phrase;
}

export async function startVaultRecovery(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Recover with 12 words', exact: true }).click();

  await expect(page.getByLabel('Recovery words', { exact: true })).toBeVisible();
}

export function vaultUnlockUrl(workspace: string | URL): string {
  const url = new URL(workspace);

  url.pathname = `${url.pathname.replace(/\/$/, '')}/unlock`;

  return url.href;
}

export async function expireSession(email: string): Promise<void> {
  const pool = await isolatedPool();

  try {
    const result = await pool.query(
      "UPDATE auth_sessions SET expire = now() - interval '1 second' WHERE sess->'passport'->'user'->>'id' = (SELECT id::text FROM auth_users WHERE email = $1) AND revoked_at IS NULL AND expire > now()",
      [email],
    );

    expect(result.rowCount).toBe(1);
  } finally {
    await pool.end();
  }
}

export async function passkeySignup(page: Page, email = address()): Promise<string> {
  await page.goto(authPage('/en/sign-up'));

  await page.getByLabel('Email address', { exact: true }).fill(email);

  await page.getByRole('button', { name: 'Create account with a passkey', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible({ timeout: 15000 });

  const code = await readMailCode(email);

  await page.getByLabel('Verification code', { exact: true }).fill(code);

  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

  return email;
}

export async function virtualPasskey(page: Page, hasPrf = true) {
  const cdp = await page.context().newCDPSession(page);

  await cdp.send('WebAuthn.enable');

  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });

  const credentialIds = async () => {
    const result = await cdp.send('WebAuthn.getCredentials', { authenticatorId });

    return result.credentials.map(({ credentialId }) => credentialId);
  };

  return { cdp, authenticatorId, credentialIds };
}

export function authPage(path: string): string {
  return surfacePage('AUTH', path);
}

export function appPage(path: string): string {
  return surfacePage('APP', path);
}

export function sitePage(path: string): string {
  return surfacePage('SITE', path);
}

export function vaultPage(path: string): string {
  return surfacePage('VAULT', path);
}

function surfacePage(surface: 'APP' | 'AUTH' | 'SITE' | 'VAULT', path: string): string {
  const { ports } = resolvePorts();

  const mode = process.env['E2E_AUTH'];

  if (mode !== 'single' && mode !== 'android') {
    return localWebOrigins(ports.e2eAuth)[`${surface}_ORIGIN`] + path;
  }

  const { e2eAuthSingle: port } = ports;
  const origin = mode === 'android' ? `http://127.0.0.1:${port}` : localSingleWebOrigin(port).SITE_ORIGIN;

  if (surface === 'SITE') {
    return origin + path;
  }

  const segment = { AUTH: `/${authSegment}`, APP: '', VAULT: `/${vaultSegment}` }[surface];

  return origin + applicationMount + path.replace(/^(\/(?:en|es))(?=\/|$)/, `$1${segment}`);
}

export async function signup(page: Page, email = address(), returnTo?: string): Promise<string> {
  const query = returnTo ? `?${new URLSearchParams({ returnTo })}` : '';

  await page.goto(authPage(`/en/sign-up/password${query}`));

  await completePasswordSignup(page, email);

  await expect(page).toHaveURL(returnTo === '/' ? vaultPage('/en/') : appPage(`/en${returnTo ?? '/home'}`));

  await expect(page.getByRole('heading', { name: returnTo ? 'Vault example' : 'Home', exact: true })).toBeVisible();

  return email;
}

export async function completePasswordSignup(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email address', { exact: true }).fill(email);

  await page.getByLabel('Password', { exact: true }).fill(password);

  const [created] = await Promise.all([
    page.waitForResponse('**/api/auth/password/sign-up'),
    page.getByRole('button', { name: 'Create an account', exact: true }).click(),
  ]);

  expect(created.status()).toBe(201);

  await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible();

  const code = await readMailCode(email);

  await page.getByLabel('Verification code', { exact: true }).fill(code);
}

export async function openAccount(page: Page): Promise<Locator> {
  const sidebar = page.locator('app-sidebar');
  const navbar = page.locator('nav[appUI="navbar"]');

  await expect(sidebar.or(navbar).filter({ visible: true }).first()).toBeVisible();

  const desktop = await sidebar.isVisible();

  if (desktop) {
    await page.getByRole('button', { name: /^(Account menu|Menú de cuenta)$/ }).click();

    return page.locator('#workspace-account-popover');
  }

  const drawer = page.locator('#mobile-navigation');
  const drawerOpen = await drawer.isVisible();

  if (!drawerOpen) {
    await navbar.getByRole('button', { name: /^(Menu|Menú)$/ }).click();
  }

  const details = drawer.locator('footer > details');
  const open = await details.getAttribute('open');

  if (open === null) {
    await details.locator(':scope > summary').click();
  }

  return details;
}

export async function logout(page: Page): Promise<void> {
  const account = await openAccount(page);

  await account.getByRole('button', { name: 'Sign out', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();
}

export async function requestRecoveryCode(
  page: Page,
  email: string,
  flow: 'reset' | 'recovery',
  locale = 'en',
): Promise<void> {
  const reset = flow === 'reset';
  const endpoint = `/api/auth/${reset ? 'password/reset/request' : 'recovery/request'}`;

  await page.goto(authPage(`/${locale}/${reset ? 'forgot-password' : 'recovery'}`));

  const [response] = await Promise.all([
    page.waitForResponse((result) => result.url().endsWith(endpoint) && result.request().method() === 'POST'),
    submitEmailEntry(page, email),
  ]);

  expect(response.status()).toBe(202);
}

export async function submitEmailEntry(page: Page, email: string): Promise<void> {
  const form = page.locator('app-email-entry');
  const submit = form.getByRole('button');

  await expect(submit).toBeEnabled({ timeout: 15_000 });

  await form.getByRole('textbox').fill(email);

  // Firefox can deliver pointerup without a click on this form, including after it is already hydrated.
  await submit.press('Enter');
}

export async function passwordStart(page: Page, email: string, value = password): Promise<void> {
  await page.goto(authPage('/en/sign-in/password'));

  await page.getByLabel('Email address', { exact: true }).fill(email);

  await page.getByLabel('Password', { exact: true }).fill(value);

  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();
}

export const test = base.extend<{ consoleErrors: void; rateLimitIsolation: void }>({
  consoleErrors: [
    async ({ browser }, use, info) => {
      const contexts = new Set<BrowserContext>();
      const pageNumbers = new Map<Page, number>();
      const errors: string[] = [];
      const record = (message: ConsoleMessage) => {
        const page = message.page();

        if (message.type() !== 'error' || !page) {
          return;
        }

        const number = pageNumbers.get(page) ?? pageNumbers.size + 1;

        pageNumbers.set(page, number);
        // Capture text from synthetic journeys without fetching console arguments or network payloads.
        errors.push(`[Page ${number}] ${message.text()}`);
      };
      const observe = (context: BrowserContext) => {
        contexts.add(context);
        context.on('console', record);
      };

      browser.on('context', observe);

      try {
        await use();
      } finally {
        browser.off('context', observe);
        for (const context of contexts) {
          context.off('console', record);
        }

        if (info.status !== 'skipped' && info.status !== info.expectedStatus && errors.length > 0) {
          const path = info.outputPath('browser-console-errors.txt');

          await writeFile(path, `${errors.join('\n')}\n`);

          await info.attach('browser-console-errors', { path, contentType: 'text/plain' });

          await unlink(path);
        }
      }
    },
    { auto: true },
  ],
  rateLimitIsolation: [
    async ({ consoleErrors: _consoleErrors, context }, use) => {
      await context.setExtraHTTPHeaders({
        ...authClientHeaders(),
        'x-e2e-telemetry-scope': randomUUID(),
      });

      // Independent journeys share the fixture's service-wide auth budget.
      // Renew only that bucket in the isolated database and retain all client limits.
      const pool = await isolatedPool();

      try {
        await pool.query("DELETE FROM auth_rate_limits WHERE key = 'global'");
      } finally {
        await pool.end();
      }

      await use();
    },
    { auto: true },
  ],
});

export async function observeBrowserActivities(page: Page): Promise<BrowserActivity[]> {
  const activities: BrowserActivity[] = [];

  await page.addInitScript((key) => localStorage.setItem(key, 'accept:0-0-0-1'), browserConsentKey);

  page.on('response', (response) => {
    if (!(response.url().endsWith('/telemetry/activity') && response.status() === 202)) {
      return;
    }

    const activity: BrowserActivity = response.request().postDataJSON();

    if (activity.kind !== 'usage') {
      activities.push(activity);
    }
  });

  return activities;
}
