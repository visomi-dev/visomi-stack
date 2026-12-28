import { generate } from 'otplib';

import { expect, test, signup, logout, passwordStart } from './support/fixtures';

test(
  'sets up TOTP locally and signs in with a replacement backup code',
  { tag: ['@totp', '@recovery-codes'] },
  async ({ page, context }) => {
    const email = await signup(page);

    await page.goto('/en/security/totp');

    await page.getByRole('button', { name: 'Set up authenticator', exact: true }).click();

    const manualKey = page.locator('app-manage-totp code');

    await expect(manualKey).not.toBeEmpty();

    const secret = await manualKey.innerText();

    await expect(page.locator('app-totp-qr canvas')).toHaveJSProperty('width', 240);

    const code = await generate({ secret });

    await page.getByLabel('Verification code', { exact: true }).fill(code);

    await page.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page.locator('app-backup-display li')).toHaveCount(10);

    const html = await context.request.get('/en/security/totp');
    const result7 = await html.text();

    expect(result7).not.toContain(secret);
    const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));

    expect(storage).not.toContain(secret);

    await page.goto('/en/security/recovery-codes');

    await page.getByRole('button', { name: 'Replace backup codes', exact: true }).click();

    await page.getByRole('button', { name: 'Confirm', exact: true }).click();

    await expect(page.locator('app-backup-display li')).toHaveCount(10);

    const backup = await page.locator('app-backup-display li').first().innerText();

    await logout(page);

    await passwordStart(page, email);

    const verification = page.getByLabel('Verification code', { exact: true });

    await expect(verification).toHaveAttribute('maxlength', '6');

    await verification.fill('001');

    const useBackup = page.getByRole('button', { name: 'Use a backup code', exact: true });

    await useBackup.click();

    await expect(verification).toHaveValue('');

    await expect(verification).not.toHaveAttribute('maxlength');

    await verification.fill(backup);

    await page.getByRole('button', { name: 'Use authenticator app', exact: true }).click();

    await expect(verification).toHaveValue('');

    await expect(verification).toHaveAttribute('maxlength', '6');

    await useBackup.click();

    await expect(verification).not.toHaveAttribute('maxlength');

    await verification.fill(backup);

    await expect(verification).toHaveValue(backup);

    await page.getByRole('button', { name: 'Verify', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  },
);
