import { readMailCode } from '@visomi-stack/dev-testing';

import { authPage, expect, test, address, password } from './support/fixtures';
import { separated, reviewSizes } from './support/auth-presentation';

test(
  'keeps access actions separated, password controls usable and language changes explicit',
  { tag: ['@sign-in', '@sign-up', '@pwd-auth'] },
  async ({ page }) => {
    await page.goto(authPage('/es/sign-up/password'));

    await expect(page.getByRole('navigation', { name: 'Idioma', exact: true }).getByRole('link')).toHaveText('English');

    await expect(page.getByRole('link', { name: 'Español', exact: true })).toHaveCount(0);

    const input = page.locator('#account-password');
    const toggle = page.getByRole('button', { name: 'Mostrar u ocultar contraseña', exact: true });

    await input.fill(password);

    await reviewSizes(page, async () => {
      const bounds = await toggle.boundingBox();

      expect(bounds?.height).toBeGreaterThanOrEqual(44);

      await toggle.click();

      await expect(input).toHaveAttribute('type', 'text');

      await expect(input).toHaveValue(password);

      await toggle.click();

      await expect(input).toHaveAttribute('type', 'password');
    });

    await page.goto(authPage('/en/reset-password'));

    await expect(page.getByRole('status').filter({ hasText: 'We couldn’t resume verification.' })).toContainText(
      'We couldn’t resume verification.',
    );

    await reviewSizes(page, async () => {
      const bounds = await page.getByRole('link', { name: 'Start again', exact: true }).boundingBox();

      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    });

    await page.goto(authPage('/en/sign-up/password'));

    const email = address();

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Create an account', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Verify your email', exact: true })).toBeVisible();

    await reviewSizes(page, async () => {
      const codeInput = page.locator('app-code-entry app-pin-input');

      await expect(page.getByRole('button', { name: 'Verify', exact: true })).toHaveCount(0);

      const resend = page.getByRole('button', { name: /Send a new code/ });
      const exit = page.getByRole('button', { name: 'Sign out', exact: true });

      await separated(codeInput, resend);

      await separated(resend, exit);

      await exit.scrollIntoViewIfNeeded();

      await expect(exit).toBeInViewport();
    });

    const code = await readMailCode(email);
    const incorrect = ((Number(code) + 1) % 1_000_000).toString().padStart(6, '0');

    await page.getByLabel('Verification code', { exact: true }).fill(incorrect);

    await expect(page.getByRole('alert')).toContainText('We couldn’t verify these details.');

    await expect(page.getByLabel('Verification code', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');

    await expect(page.getByText('Complete this field.', { exact: true })).toBeHidden();

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  },
);
