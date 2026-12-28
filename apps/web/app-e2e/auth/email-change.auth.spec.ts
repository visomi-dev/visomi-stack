import { readMailCode } from '@visomi-stack/dev-testing';

import { authClientHeaders, expect, test, address, signup, passwordStart } from './support/fixtures';

test(
  'changes email and revokes another session from the security pages',
  { tag: ['@otp', '@session'] },
  async ({ page, browser }) => {
    await signup(page);

    const replacement = address();

    await page.goto('/en/account');

    await page.getByLabel('Email address', { exact: true }).fill(replacement);

    await page.getByRole('button', { name: 'Change email', exact: true }).click();

    await expect(page.getByLabel('Verification code', { exact: true })).toBeVisible();

    const code = await readMailCode(replacement);

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await page.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page.getByText('Email updated.', { exact: true })).toBeVisible();

    const otherContext = await browser.newContext({
      extraHTTPHeaders: authClientHeaders(),
      baseURL: test.info().project.use.baseURL,
    });
    const other = await otherContext.newPage();

    try {
      await passwordStart(other, replacement);

      const factor = await readMailCode(replacement);

      await other.getByLabel('Verification code', { exact: true }).fill(factor);

      await expect(other.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

      await page.goto('/en/security/sessions');

      await expect(page.getByRole('heading', { name: 'Other session', exact: true })).toBeVisible();

      await page.getByRole('button', { name: 'End other sessions', exact: true }).click();

      await page.getByRole('button', { name: 'Confirm', exact: true }).click();

      await expect(page.getByRole('heading', { name: 'Other session', exact: true })).toHaveCount(0);

      await other.reload();

      await expect(other.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();
    } finally {
      await otherContext.close();
    }
  },
);
