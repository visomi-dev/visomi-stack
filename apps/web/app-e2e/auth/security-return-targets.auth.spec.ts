import { appPage, authPage, expect, test, address, signup } from './support/fixtures';

test(
  'filters return targets before redirecting to sign-in and reauthentication',
  { tag: ['@session', '@sign-in'] },
  async ({ page }) => {
    await page.goto('/en/account?code=synthetic-proof');

    await expect(page).toHaveURL(authPage('/en/sign-in?returnTo=%2Faccount'));

    await signup(page);

    await page.route('**/api/auth/email/change/request', (route) =>
      route.fulfill({ status: 403, json: { error: 'reauthentication_required' } }),
    );

    await page.goto('/en/account?code=synthetic-proof');

    await page.getByLabel('Email address', { exact: true }).fill(address());

    await page.getByRole('button', { name: 'Change email', exact: true }).click();

    await expect(page).toHaveURL(authPage('/en/reauthenticate'));

    await expect(page.getByRole('link', { name: 'Cancel', exact: true })).toHaveAttribute(
      'href',
      appPage('/en/security'),
    );
  },
);
