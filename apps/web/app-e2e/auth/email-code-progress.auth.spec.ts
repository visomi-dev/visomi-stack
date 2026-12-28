/* eslint playwright/expect-expect: ["warn", {
  "assertFunctionNames": ["expect", "checkBusy", "checkAutomaticBusy"]
}] */

import type { Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import { authPage, expect, test, address, password, signup, logout, passwordStart } from './support/fixtures';
import { checkBusy, describeFormProgress } from './support/form-progress';

async function pendingAccount(page: Page, locale: string): Promise<string> {
  const email = address();

  await page.goto(authPage(`/${locale}/sign-up/password`));

  await page.locator('input[type="email"]').fill(email);

  await page.locator('#account-password').fill(password);

  await page.locator('button[type="submit"]').click();

  await expect(page.locator('#verification-code')).toBeEnabled();

  return email;
}

async function localizePasswordChallenge(page: Page, locale: string, email: string): Promise<void> {
  if (locale !== 'es') {
    return;
  }

  // Changing locales restarts this sensitive step; request a fresh localized challenge.
  await page.goto(authPage('/es/sign-in/password'));

  await page.locator('input[type="email"]').fill(email);

  await page.locator('#account-password').fill(password);

  await page.locator('button[type="submit"]').click();
}

async function checkAutomaticBusy(page: Page, code: string, endpoint: string, screenshot: string): Promise<void> {
  const form = page.locator('app-code-entry form');
  const input = form.locator('#verification-code');
  const entry = page.locator('app-code-entry');
  const field = entry.locator('[aria-busy]').filter({ has: page.locator('#verification-code') });
  const status = entry.locator('span[aria-live="polite"]');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;

  await expect(input).toBeEnabled();

  await expect(form.getByRole('button')).toHaveCount(0);

  await page.route(`**/api/auth/${endpoint}`, async (route) => {
    requests++;

    await gate;

    await route.fulfill({ status: 400, json: { error: 'invalid_credentials' } });
  });

  try {
    await input.fill(code);

    await expect(field).toHaveAttribute('aria-busy', 'true');

    await expect(input).toBeDisabled();

    await expect(status).toHaveText(/Verifying code|Verificando el código/);

    await expect(field.locator('[appUI="loader"]')).toBeVisible();

    await expect(page.locator('app-auth-feedback [appUI="loader"]')).toHaveCount(0);

    await expect(page.locator('button[aria-busy="true"]')).toHaveCount(0);

    await expect.poll(() => requests).toBe(1);

    await input.dispatchEvent('input');

    expect(requests).toBe(1);

    await page.screenshot({ path: test.info().outputPath(screenshot), animations: 'disabled' });
  } finally {
    release();
  }

  await expect(field).toHaveAttribute('aria-busy', 'false');

  await expect(status).toBeEmpty();

  await expect(input).toBeEnabled();

  await expect(page.locator('[data-action-error]')).toBeFocused();
}

describeFormProgress((locale) => {
  test('email verification does not mark sign-out busy', { tag: '@otp' }, async ({ page }) => {
    await pendingAccount(page, locale);

    await checkAutomaticBusy(page, '001234', 'email/verify', 'verify-email-busy.png');
  });

  test('resend keeps its own progress and accessible announcement', { tag: '@otp' }, async ({ page }) => {
    await page.clock.install();

    await pendingAccount(page, locale);

    await page.clock.fastForward(61_000);

    await checkBusy(page, page.locator('app-resend-code button'), 'challenges/resend', 'resend-busy.png');
  });

  test('account email change keeps progress in the email form', { tag: '@otp' }, async ({ page }) => {
    await signup(page);

    await page.goto(`/${locale}/account`);

    await page.locator('input[type="email"]').fill(address());

    await checkBusy(page, page.locator('app-email-entry button'), 'email/change/request', 'change-email-busy.png');
  });

  test(
    'new-device email verification announces progress without a submit button',
    { tag: '@otp' },
    async ({ page }) => {
      const email = await signup(page);

      await logout(page);

      await passwordStart(page, email);

      await localizePasswordChallenge(page, locale, email);

      const code = await readMailCode(email);

      await checkAutomaticBusy(page, code, 'password/verify', 'password-verify-busy.png');
    },
  );
});
