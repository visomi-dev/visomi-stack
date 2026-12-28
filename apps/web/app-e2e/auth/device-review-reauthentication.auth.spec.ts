import { appPage, authPage, expect, test, signup } from './support/fixtures';

test(
  'cancels reauthentication back to the exact device review',
  { tag: ['@devices', '@session'] },
  async ({ page }) => {
    await signup(page);

    const requestId = '11111111-1111-4111-8111-111111111111';
    const destination = `/security/devices/review?requestId=${requestId}`;

    await page.route('**/api/auth/device-approval/review', (route) =>
      route.fulfill({ json: { requestId, status: 'pending', expiresAt: '2099-01-01T00:00:00.000Z' } }),
    );

    await page.goto(authPage(`/en/reauthenticate?returnTo=${encodeURIComponent(destination)}`));

    const cancel = page.getByRole('link', { name: 'Cancel', exact: true });

    await expect(cancel).toHaveAttribute('href', appPage(`/en${destination}`));

    await cancel.click();

    await expect(page).toHaveURL(`/en${destination}`);

    const pairing = page.getByLabel('Pairing code', { exact: true });

    await expect(pairing).toBeVisible();

    await expect(pairing).toHaveAttribute('maxlength', '6');

    await expect(pairing).toHaveAttribute('autocomplete', 'off');
  },
);
