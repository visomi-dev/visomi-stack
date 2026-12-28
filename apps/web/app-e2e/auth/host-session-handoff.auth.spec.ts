import { readMailCode } from '@visomi-stack/dev-testing';

import { test, expect, password, signup } from './support/fixtures';
import { hostOf } from './support/surface-host';

test(
  'returns sign-up and sign-in to the vault and revokes all three host sessions from the app',
  { tag: ['@sign-in', '@sign-up', '@session'] },
  async ({ page }) => {
    const vaultPath = '/';
    const email = await signup(page, undefined, vaultPath);
    const vault = hostOf(page.url(), 'vault');
    const auth = hostOf(page.url(), 'auth');
    const app = hostOf(page.url(), 'app');

    await expect(page).toHaveURL(`${vault}/en${vaultPath}`);

    await page.goto(`${app}/en/security/sessions`);

    const snapshot = await page.request.get(`${app}/api/auth/session`);
    const { csrfToken } = await snapshot.json();
    const listing = await page.request.get(`${app}/api/auth/sessions`);
    const { sessions } = await listing.json();

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ current: true });

    const revoked = await page.request.delete(`${app}/api/auth/sessions/${sessions[0].id}`, {
      headers: { origin: app, 'x-csrf-token': csrfToken },
    });

    expect(revoked.status()).toBe(204);

    for (const origin of [auth, app, vault]) {
      const response = await page.request.get(`${origin}/api/auth/session`);

      const session = await response.json();

      expect(session).toMatchObject({ access: 'anonymous' });
    }

    // A separate tab shares the revoked cookies without racing the app tab’s session refresh.
    const returning = await page.context().newPage();

    await returning.goto(`${vault}/en${vaultPath}`);

    const query = new URLSearchParams({ returnTo: vaultPath });

    await expect(returning).toHaveURL(`${auth}/en/sign-in?${query}`);

    await returning.getByRole('link', { name: 'Use a password', exact: true }).click();

    await returning.getByLabel('Email address', { exact: true }).fill(email);

    await returning.getByLabel('Password', { exact: true }).fill(password);

    await returning.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(returning.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();

    const verification = await readMailCode(email);

    await returning.getByLabel('Verification code', { exact: true }).fill(verification);

    await expect(returning).toHaveURL(`${vault}/en${vaultPath}`);
  },
);
