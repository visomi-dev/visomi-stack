import { authPage, expect, test, signup } from './support/fixtures';
import { separated, reviewSizes } from './support/auth-presentation';

test(
  'keeps security navigation apart from actions and groups destructive confirmations',
  { tag: '@security-ui' },
  async ({ page }) => {
    await signup(page);

    await page.goto('/en/security');

    await reviewSizes(page, async () => {
      const hierarchy = await page.locator('main').evaluate((main) => {
        const titleSize = Number.parseFloat(getComputedStyle(main.querySelector('h1')!).fontSize);

        return [...main.querySelectorAll('h2')].every(
          (heading) => Number.parseFloat(getComputedStyle(heading).fontSize) < titleSize,
        );
      });

      expect(hierarchy).toBe(true);
    });

    for (const [path, action] of [
      ['passkeys', 'Add a passkey'],
      ['totp', 'Set up authenticator'],
      ['recovery-codes', 'Replace backup codes'],
      ['password', 'Remove password'],
    ]) {
      await page.goto(`/en/security/${path}`);

      const control = page.getByRole(path === 'passkeys' ? 'link' : 'button', { name: action, exact: true });

      await expect(control).toBeEnabled();

      await reviewSizes(page, () =>
        separated(page.getByRole('link', { name: 'Back to security', exact: true }), control),
      );
    }

    await page.goto(authPage('/en/google/manage'));

    await expect(
      page.getByRole('status').filter({ hasText: 'You can’t sign in with Google right now.' }),
    ).toContainText('You can’t sign in with Google right now.');

    await page.goto('/en/security/recovery-codes');

    await page.getByRole('button', { name: 'Replace backup codes', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Replace backup codes', exact: true })).toHaveAttribute(
      'aria-expanded',
      'true',
    );

    await reviewSizes(page, async () => {
      const confirm = page.getByRole('button', { name: 'Confirm', exact: true });
      const cancel = page.getByRole('button', { name: 'Cancel', exact: true });

      await separated(confirm, cancel, page.viewportSize()!.width >= 640);

      await separated(page.getByRole('link', { name: 'Back to security', exact: true }), cancel);

      await cancel.focus();

      await cancel.scrollIntoViewIfNeeded();

      const navigation = page.locator('nav[appUI="navbar"]');

      const [button, bar] = await Promise.all([cancel.boundingBox(), navigation.boundingBox()]);

      expect(button!.y + button!.height).toBeLessThanOrEqual(bar?.y ?? page.viewportSize()!.height);
    });

    await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Replace backup codes', exact: true })).toBeFocused();
  },
);
