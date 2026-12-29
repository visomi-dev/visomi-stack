import { expect, test, address, authPage, sitePage } from './support/fixtures';

for (const { path, locale, label, settings } of [
  { path: 'sign-in', locale: 'en', label: 'Privacy policy', settings: 'Privacy' },
  { path: 'sign-up', locale: 'es', label: 'Política de privacidad', settings: 'Privacidad' },
] as const) {
  test(`${path} links to the localized public policy`, { tag: ['@sign-in', '@sign-up'] }, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });

    await page.goto(authPage(`/${locale}/${path}`));

    const footer = page.getByRole('contentinfo');
    const policy = footer.getByRole('link', { name: label, exact: true });
    const destination = sitePage(`/${locale}/privacy-policy/`);

    await expect(footer.getByRole('link', { name: settings, exact: true })).toBeVisible();

    await expect(policy).toHaveAttribute('href', destination);

    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);

    expect(scrollWidth).toBeLessThanOrEqual(320);

    await policy.click();

    await expect(page).toHaveURL(destination);

    await expect(page.getByRole('heading', { name: label, level: 1, exact: true })).toBeVisible();
  });
}

test(
  'keeps the device review destination when changing the sign-in language',
  { tag: ['@sign-in', '@i18n'] },
  async ({ page }) => {
    const destination = '/security/devices/review?requestId=11111111-1111-4111-8111-111111111111';

    await page.goto(`/en${destination}`);

    await page.getByRole('link', { name: 'Español', exact: true }).click();

    await expect(page).toHaveURL(
      (url) => url.pathname === '/es/sign-in' && url.searchParams.get('returnTo') === destination,
    );

    await expect(page.getByRole('link', { name: 'Usar contraseña', exact: true })).toBeVisible();
  },
);

test(
  'presents direct actions in both languages, mobile and dark mode',
  { tag: ['@sign-in', '@sign-up', '@i18n'] },
  async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });

    await page.goto(authPage('/es/sign-in'));

    await expect(page.getByRole('heading', { name: 'Opciones para iniciar sesión', exact: true })).toBeVisible();

    await expect(
      page.getByRole('button', { name: 'Iniciar sesión con una clave de acceso', exact: true }),
    ).toBeVisible();

    await expect(page.getByRole('link', { name: 'Usar contraseña', exact: true })).toBeVisible();

    const switcher = page.getByRole('button', { name: 'Tema oscuro', exact: true });

    await expect(switcher).toBeEnabled();

    await switcher.focus();

    await page.keyboard.press('Space');

    await expect(switcher).toHaveAttribute('aria-pressed', 'true');

    await expect(page.locator('app-root')).toHaveClass(/dark/);

    const result2 = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

    expect(result2).toBe(true);

    await page.evaluate(() => document.fonts.ready);

    await page.screenshot({ path: info.outputPath('sign-in-es-mobile-dark.png'), animations: 'disabled' });

    await page.getByRole('link', { name: 'Usar contraseña', exact: true }).click();

    await expect(page.getByRole('link', { name: 'English', exact: true })).toHaveAttribute(
      'href',
      '/en/sign-in/password',
    );

    await page.getByRole('link', { name: 'English', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Sign in with a password', exact: true })).toBeVisible();

    await page.getByLabel('Email address', { exact: true }).fill('invalid-email');

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page.locator('#password-email')).toHaveAttribute('aria-invalid', 'true');

    await expect(page.locator('#password-email')).toBeFocused();

    await page.getByLabel('Email address', { exact: true }).fill(address());

    await page.getByLabel('Password', { exact: true }).fill('synthetic-incorrect-password');

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page.getByRole('alert')).toContainText('We couldn’t verify these details.');

    await expect(page.getByRole('alert')).toBeFocused();

    await expect(page.getByLabel('Password', { exact: true })).not.toHaveAttribute('aria-invalid', 'true');

    await expect(page.getByText('Complete this field.', { exact: true })).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto(authPage('/en/sign-in'));

    const lightSwitcher = page.getByRole('button', { name: 'Dark theme', exact: true });

    await expect(lightSwitcher).toBeEnabled();

    await expect(lightSwitcher).toHaveAttribute('aria-pressed', 'true');

    await lightSwitcher.focus();

    await page.keyboard.press('Enter');

    await expect(lightSwitcher).toHaveAttribute('aria-pressed', 'false');

    await expect(page.locator('app-root')).not.toHaveClass(/dark/);

    await page.screenshot({ path: info.outputPath('sign-in-en-desktop-light.png'), animations: 'disabled' });

    await page.emulateMedia({ reducedMotion: 'reduce' });

    await expect(lightSwitcher.locator('svg').first()).toHaveCSS('animation-name', 'none');

    await page.evaluate(() => {
      document.documentElement.style.zoom = '2';
    });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);

    expect(overflow).toBe(false);

    await expect(page.getByRole('button', { name: 'Sign in with a passkey', exact: true })).toBeVisible();
  },
);
