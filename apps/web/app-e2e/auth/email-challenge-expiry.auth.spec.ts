import { readMailCode } from '@visomi-stack/dev-testing';

import { expect, test, address, password, expireEmailVerification, authPage } from './support/fixtures';

test(
  'requests and verifies a fresh email challenge after the displayed challenge expires',
  { tag: '@otp' },
  async ({ page }) => {
    const email = address();

    await page.clock.install();

    await page.goto(authPage('/en/sign-up/password'));

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Create an account', exact: true }).click();

    await expect(page.getByLabel('Verification code', { exact: true })).toBeVisible();

    await expireEmailVerification(email);

    await page.clock.fastForward(11 * 60_000);

    await expect(page.getByLabel('Verification code', { exact: true })).toHaveCount(0);

    await page.route('**/api/auth/email/request', async (route) => {
      const response = await route.fetch();

      await page.clock.setSystemTime(Date.now());

      await route.fulfill({ response });
    });

    await page.getByRole('button', { name: 'Request a code', exact: true }).click();

    await expect(page.getByLabel('Verification code', { exact: true })).toBeEnabled();

    const code = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page).toHaveURL('/en/home');
  },
);
