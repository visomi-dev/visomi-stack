import { readMailCode } from '@visomi-stack/dev-testing';

import { expect, test, signup, logout, passwordStart, password } from './support/fixtures';

test(
  'requires a second factor and restarts a lost challenge after reload',
  { tag: ['@pwd-auth', '@otp'] },
  async ({ page }) => {
    const email = await signup(page);

    await logout(page);

    await passwordStart(page, email);

    await page.reload();

    await expect(page.getByText('We couldn’t resume verification.', { exact: false })).toBeVisible();

    await page.getByRole('link', { name: 'Start again', exact: true }).click();

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();

    const code = await readMailCode(email);

    await expect(page).toHaveURL(/sign-in\/verify/);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  },
);
