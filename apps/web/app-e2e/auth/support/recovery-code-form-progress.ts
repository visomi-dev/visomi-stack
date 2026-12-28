import type { Page } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import { expect, logout, password, requestRecoveryCode, signup } from './fixtures';
import { checkBusy } from './form-progress';

async function fillResetPassword(page: Page, flow: string): Promise<void> {
  if (flow === 'reset') {
    await page.locator('#reset-password').fill(password);
  }
}

export function recoveryCodeFormProgress(locale: string, flow: 'reset' | 'recovery') {
  return async ({ page }: { page: Page }) => {
    const email = await signup(page);

    await logout(page);

    await requestRecoveryCode(page, email, flow, locale);

    const input = page.locator(flow === 'reset' ? '#reset-code' : '#recovery-email-code');

    await expect(input).toBeEnabled();

    await expect(input).toHaveAttribute('autocomplete', 'one-time-code');

    const factorKind = page.locator('select');
    const factor = page.locator(flow === 'reset' ? '#reset-factor' : '#recovery-factor');

    await factorKind.selectOption('totp');

    await expect(factor).toHaveAttribute('maxlength', '6');

    await expect(factor).toHaveAttribute('autocomplete', 'off');

    await factor.fill('001');

    await factorKind.selectOption('recovery_code');

    await expect(factor).toHaveValue('');

    await expect(factor).not.toHaveAttribute('maxlength');

    await factor.fill('SYNTHETIC-BACKUP');

    await factorKind.selectOption('totp');

    await expect(factor).toHaveValue('');

    await factorKind.selectOption('none');

    const code = await readMailCode(email);

    await input.fill(code);

    await fillResetPassword(page, flow);

    await checkBusy(
      page,
      page.locator('button[type="submit"]'),
      flow === 'reset' ? 'password/reset/complete' : 'recovery/verify',
      `${flow}-verify-busy.png`,
    );
  };
}
