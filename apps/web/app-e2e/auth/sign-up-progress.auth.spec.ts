import { authPage, expect, test, address } from './support/fixtures';
import { describeFormProgress } from './support/form-progress';
import { initiatingButtonProgress } from './support/initiating-button-progress';

describeFormProgress((locale) => {
  for (const [path, endpoint, area] of [
    ['sign-up', 'passkeys/registration/options', { tag: '@sign-up' }],
    ['sign-up/password', 'password/sign-up', { tag: '@sign-up' }],
  ] as const) {
    test(`${path} keeps progress in its initiating button`, area, initiatingButtonProgress(locale, path, endpoint));
  }

  test('passkey cancellation restores the initiating button', { tag: '@sign-up' }, async ({ page, browserName }) => {
    // eslint-disable-next-line playwright/no-skipped-test -- WebAuthn coverage uses Chromium.
    test.skip(browserName !== 'chromium', 'Passkey browser coverage uses Chromium.');

    await page.addInitScript(() => {
      Object.defineProperty(navigator.credentials, 'create', {
        configurable: true,
        value: () =>
          new Promise((_resolve, reject) => {
            (window as Window & { cancelSyntheticPasskey?: () => void }).cancelSyntheticPasskey = () =>
              reject(new DOMException('Synthetic cancellation', 'NotAllowedError'));
          }),
      });
    });

    await page.goto(authPage(`/${locale}/sign-up`));

    await page.locator('input[type="email"]').fill(address());

    const button = page.locator('button[type="submit"]');

    await expect(button).toHaveText(
      locale === 'es' ? 'Crear cuenta con una clave de acceso' : 'Create account with a passkey',
    );

    const before = await button.boundingBox();

    await button.click();

    await expect(button).toHaveAttribute('aria-busy', 'true');

    await expect
      .poll(() =>
        page.evaluate(() => typeof (window as Window & { cancelSyntheticPasskey?: () => void }).cancelSyntheticPasskey),
      )
      .toBe('function');

    await expect(page.locator('app-auth-feedback [appUI="loader"]')).toHaveCount(0);

    await page.evaluate(() => {
      (window as Window & { cancelSyntheticPasskey?: () => void }).cancelSyntheticPasskey!();
    });

    await expect(button).toBeEnabled();

    await expect(button).toHaveAttribute('aria-busy', 'false');

    await expect(page.locator('[data-action-error]')).toBeFocused();

    const after = await button.boundingBox();

    expect(after?.width).toBe(before?.width);
    expect(after?.height).toBe(before?.height);

    await expect(page).toHaveURL(authPage(`/${locale}/sign-up`));
  });
});
