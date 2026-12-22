import type { Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  expect,
  test,
  address,
  password,
  logout,
  expireAuthentication,
  passkeySignup,
  authPage,
  appPage,
  virtualPasskey,
} from './support/fixtures';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

const area = { tag: ['@passkeys', '@sign-in', '@sign-up'] };

type RegistrationOptions = { options: { rp: { id: string }; user: { id: string; name: string; displayName: string } } };

async function signInWithoutRename(page: Page) {
  let calls = 0;

  await page.exposeFunction('recordRename', () => {
    calls++;
  });

  await page.evaluate(() => {
    const original = PublicKeyCredential.signalCurrentUserDetails.bind(PublicKeyCredential);

    PublicKeyCredential.signalCurrentUserDetails = (details) => {
      const view: Window & { recordRename?: () => Promise<void> } = window;

      void view.recordRename?.();

      return original(details);
    };
  });

  await page.getByRole('button', { name: 'Sign in with a passkey', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

  expect(calls).toBe(0);
}

test('registers and authenticates a real virtual passkey through the browser', area, async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);

  await cdp.send('WebAuthn.enable');

  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  const email = address();

  await page.goto(authPage('/en/sign-up'));

  await page.getByLabel('Email address', { exact: true }).fill(email);

  let complete!: (value: RegistrationOptions) => void;
  const registration = new Promise<RegistrationOptions>((resolve) => {
    complete = resolve;
  });

  // Retain the real response before automatic credential presence can navigate and evict its CDP body.
  await page.route(
    '**/api/auth/passkeys/registration/options',
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();

      complete(body);

      await route.fulfill({ response });
    },
    { times: 1 },
  );

  await page.getByRole('button', { name: 'Create account with a passkey', exact: true }).click();

  const options = await registration;

  expect(options.options.rp.id).toBe(new URL(authPage('/')).hostname);
  expect(options.options.user).toMatchObject({ name: email, displayName: email });
  expect(Buffer.from(options.options.user.id, 'base64url').toString()).toMatch(/^[a-f0-9-]{36}$/);

  await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible();

  const code = await readMailCode(email);

  await page.getByLabel('Verification code', { exact: true }).fill(code);

  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

  await logout(page);

  await signInWithoutRename(page);

  await page.goto('/en/security/passkeys');

  await expect(page.getByRole('heading', { name: 'Device-bound passkey', exact: true })).toBeVisible();

  await expect(page.locator('app-manage-passkeys time')).toHaveCount(2);

  await page.getByRole('button', { name: 'Rename', exact: true }).click();

  await page.getByLabel('Passkey name', { exact: true }).fill('Primary synthetic key');

  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Primary synthetic key', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Rename', exact: true }).click();

  await page.getByLabel('Passkey name', { exact: true }).fill('Cancelled synthetic name');

  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.reload();

  await expect(page.getByRole('heading', { name: 'Primary synthetic key', exact: true })).toBeVisible();

  await expect(page.getByLabel('Passkey name', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Remove', exact: true }).click();

  await page.getByRole('button', { name: 'Confirm removal', exact: true }).click();

  await expect(page.getByRole('alert')).toContainText('Keep a working sign-in method');

  await expireAuthentication(email);

  await page.goto('/en/security/password');

  await page.getByLabel('New password', { exact: true }).fill(password);

  await page.getByRole('button', { name: 'Save password', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Confirm your identity', exact: true })).toBeFocused();

  await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0);

  await page.getByRole('link', { name: 'Confirm it’s you', exact: true }).click();

  await expect(page).toHaveURL(`${authPage('/en/reauthenticate')}?returnTo=%2Fsecurity%2Fpassword`);

  await page.getByRole('button', { name: 'Confirm with a passkey', exact: true }).click();

  await expect(page).toHaveURL('/en/security/password');

  await page.getByLabel('New password', { exact: true }).fill(password);

  await page.getByRole('button', { name: 'Save password', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Password saved', exact: true })).toBeFocused();

  await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0);

  await page.goto('/en/security/passkeys');

  await page.getByRole('button', { name: 'Remove', exact: true }).click();

  await page.getByRole('button', { name: 'Confirm removal', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

  await cdp.detach();
});

test('sign-in preserves an existing passkey with a historical display name', area, async ({ page }) => {
  const { cdp, credentialIds } = await virtualPasskey(page);
  const legacyLabel = 'Historical synthetic name';

  // Model an older registration's display metadata while keeping the issued user handle and challenge.
  await page.route(
    '**/api/auth/passkeys/registration/options',
    async (route) => {
      const response = await route.fetch();
      const body = await response.json();

      body.options.user.name = legacyLabel;
      body.options.user.displayName = legacyLabel;

      await route.fulfill({ response, json: body });
    },
    { times: 1 },
  );

  await passkeySignup(page);

  const ids = await credentialIds();

  await logout(page);

  let assertions = 0;
  let renames = 0;

  cdp.on('WebAuthn.credentialAsserted', () => assertions++);
  cdp.on('WebAuthn.credentialUpdated', ({ credential }) => {
    if (credential.userName !== legacyLabel || credential.userDisplayName !== legacyLabel) {
      renames++;
    }
  });

  await signInWithoutRename(page);

  expect(assertions).toBe(1);
  expect(renames).toBe(0);
  const remaining = await credentialIds();

  expect(remaining).toEqual(ids);

  await cdp.detach();
});

test('rejects an excluded authenticator and enrolls a new one', area, async ({ page }, info) => {
  const { cdp, authenticatorId } = await virtualPasskey(page, false);

  await page.addInitScript((key) => localStorage.setItem(key, 'reject'), browserConsentKey);

  await passkeySignup(page);

  await page.goto(appPage('/en/security/passkeys'));

  await page.getByRole('link', { name: 'Add a passkey', exact: true }).click();

  await expect(page).toHaveURL(`${authPage('/en/passkeys/enroll')}?returnTo=%2Fsecurity%2Fpasskeys`);

  const button = page.getByRole('button', { name: 'Add a passkey', exact: true });
  const cancel = page.getByRole('link', { name: 'Cancel', exact: true });
  const alert = page.getByRole('alert');
  const viewports = [
    { width: 1280, height: 900 },
    { width: 375, height: 812 },
  ];
  let verifies = 0;

  page.on('request', (request) => {
    if (request.url().endsWith('/passkeys/registration/verify')) {
      verifies++;
    }
  });

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);

    await expect(button).toBeEnabled();

    await expect(cancel).toBeVisible();

    const primary = await button.boundingBox();
    const secondary = await cancel.boundingBox();

    expect(secondary!.y).toBeGreaterThanOrEqual(primary!.y + primary!.height + 12);

    await page.screenshot({
      path: info.outputPath(`enroll-idle-${viewport.width}x${viewport.height}.png`),
      animations: 'disabled',
    });
  }

  await button.press('Enter');

  await expect(alert).toContainText('This device already has a passkey for this account.');

  await expect(alert).toBeFocused();

  expect(verifies).toBe(0);

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);

    await expect(alert).toHaveCSS('border-top-width', '1px');

    await page.screenshot({
      path: info.outputPath(`enroll-error-${viewport.width}x${viewport.height}.png`),
      animations: 'disabled',
    });
  }

  await page.emulateMedia({ colorScheme: 'dark' });

  await expect(page.locator('.dark').first()).toBeAttached();

  await page.screenshot({ path: info.outputPath('enroll-error-dark-375x812.png'), animations: 'disabled' });

  await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });

  const newDevice = await virtualPasskey(page, false);

  await button.click();

  await expect(page).toHaveURL(appPage('/en/security/passkeys'));

  await expect(newDevice.credentialIds()).resolves.toHaveLength(1);

  expect(verifies).toBe(1);
});
