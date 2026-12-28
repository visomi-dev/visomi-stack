import { readMailCode } from '@visomi-stack/dev-testing';

import { expect, test, signup, logout, requestRecoveryCode, passwordStart } from './support/fixtures';

test('resets a password without signing in', { tag: '@pwd-reset' }, async ({ page, context }) => {
  const email = await signup(page);

  await logout(page);

  await requestRecoveryCode(page, email, 'reset');

  await expect(page.getByRole('heading', { name: 'Choose a new password', exact: true })).toBeVisible();

  const code = await readMailCode(email);
  const replacement = 'Replacement synthetic password 42!'; // ggignore

  await page.getByLabel('Email verification code', { exact: true }).fill(code);

  await page.getByLabel('New password', { exact: true }).fill(replacement);

  await page.getByRole('button', { name: 'Reset password', exact: true }).click();

  await expect(page.getByText('Password reset.', { exact: false })).toBeVisible();

  const session = await context.request.get('/api/auth/session');
  const result4 = await session.json();

  expect(result4.access).toBe('anonymous');

  await passwordStart(page, email, replacement);

  const factor = await readMailCode(email);

  await page.getByLabel('Verification code', { exact: true }).fill(factor);

  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
});
