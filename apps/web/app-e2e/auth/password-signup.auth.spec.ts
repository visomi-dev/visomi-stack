import { readMailCode } from '@visomi-stack/dev-testing';

import { authPage, expect, test, address, logout, openAccount, password } from './support/fixtures';

test(
  'registers with a password, protects unverified access and restores SSR sessions',
  { tag: ['@sign-up', '@pwd-auth', '@session'] },
  async ({ page, context }) => {
    const email = address();

    await page.goto(authPage('/en/sign-up/password'));

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Create an account', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible();

    const restricted = await context.request.get('/en/home');

    expect(restricted.url()).toContain('/verify-email');
    const code = await readMailCode(email);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    const rendered = await context.request.get('/en/home');
    const result3 = await rendered.text();

    expect(result3).toMatch(/<h1\b[^>]*>\s*Home\s*<\/h1>/);
    expect(rendered.headers()['cache-control']).toBe('no-store');

    await page.reload();

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    for (const width of [360, 1023, 1024, 1440]) {
      await page.setViewportSize({ width, height: 850 });

      const navigation = page.getByRole('navigation', { name: 'Primary navigation', exact: true });

      await expect(navigation).toHaveCount(1);

      for (const name of ['Home', 'Vault example']) {
        await expect(navigation.getByRole('link', { name, exact: true })).toBeVisible();
      }

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);

      expect(overflow).toBe(false);
    }

    const account = await openAccount(page);

    await account.getByRole('link', { name: 'Security', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Security', exact: true })).toBeVisible();

    const skip = page.getByRole('link', { name: 'Skip to content', exact: true });

    await expect(skip).toHaveAttribute('href', '/en/security#workspace-main');

    await skip.focus();

    await page.keyboard.press('Enter');

    await expect(page.getByRole('main')).toBeFocused();

    await logout(page);

    const blocked = await context.request.get('/en/security');

    expect(blocked.url()).toContain('/sign-in');
  },
);
