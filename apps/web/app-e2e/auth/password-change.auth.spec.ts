import { readMailCode } from '@visomi-stack/dev-testing';

import { appPage, authPage, expect, test, signup, password, expireAuthentication } from './support/fixtures';

test(
  'confirms identity on auth before submitting the password change again on app',
  { tag: '@pwd-auth' },
  async ({ page }) => {
    const email = await signup(page);

    await expireAuthentication(email);

    await page.goto('/en/security/password');

    let mutations = 0;

    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/auth/password/change') {
        mutations++;
      }
    });

    await page.getByLabel('New password', { exact: true }).fill('Do not retain this synthetic password!');

    const [rejected] = await Promise.all([
      page.waitForResponse(
        (response) => response.url() === appPage('/api/auth/password/change') && response.request().method() === 'POST',
      ),
      page.getByRole('button', { name: 'Save password', exact: true }).click(),
    ]);

    expect(rejected.status()).toBe(401);

    const heading = page.getByRole('heading', { name: 'Confirm your identity', exact: true });

    // The heading confirms reauthentication_required. Chromium can mark the request as canceled
    // after the page reads the body, making it unavailable through DevTools.
    await expect(heading).toBeVisible();

    await expect(heading).toBeFocused();

    await expect(page).toHaveURL('/en/security/password');

    await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0);

    await page.getByRole('link', { name: 'Confirm it’s you', exact: true }).click();

    await expect(page).toHaveURL(authPage('/en/reauthenticate?returnTo=%2Fsecurity%2Fpassword'));

    await page.getByLabel('Current password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Continue', exact: true }).click();

    await expect(page.getByLabel('Verification code', { exact: true })).toBeVisible();

    const code = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await page.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page).toHaveURL(appPage('/en/security/password'));

    const newPassword = page.getByLabel('New password', { exact: true });

    await expect(newPassword).toHaveValue('');

    await newPassword.fill('Do not retain this synthetic password!');

    await page.getByRole('button', { name: 'Save password', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Password saved', exact: true })).toBeFocused();

    await expect(page.getByLabel('New password', { exact: true })).toHaveCount(0);

    await page.getByRole('link', { name: 'Back to security', exact: true }).click();

    await expect(page).toHaveURL('/en/security');

    expect(mutations).toBe(2);
  },
);
