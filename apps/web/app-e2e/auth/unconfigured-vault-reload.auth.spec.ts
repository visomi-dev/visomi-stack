import { expect, signup, test, vaultPage, vaultUnlockUrl } from './support/fixtures';
import { expectAuthenticatedDocument, observeHydration, hydrationSession } from './support/session-reload';
import { note, vaultPath } from './support/vault-reload-setup';

test.beforeEach(async ({ context }) => {
  await observeHydration(context);
});

test(
  'a session without a configured vault can load setup and ordinary protected pages',
  { tag: ['@vault-setup', '@session'] },
  async ({ page }, info) => {
    await signup(page);

    const url = vaultPage(vaultPath);

    await page.goto(url);

    await expect(page).toHaveURL(url);

    const initialSession = await hydrationSession(page);

    expect(initialSession).toEqual({ status: 200, access: 'full' });

    const setup = page.getByRole('button', { name: 'Set up my vault', exact: true });

    await expect(setup).toBeEnabled();

    await expectAuthenticatedDocument(page, info, url, note, () => page.reload());

    await expect(page).toHaveURL(url);

    await expect(setup).toBeVisible();

    await expect(page.getByRole('region', { name: 'Unlock your vault', exact: true })).toHaveCount(0);

    const unsafe = new URL(vaultUnlockUrl(url));

    unsafe.search = new URLSearchParams({
      tenantId: '11111111-1111-4111-8111-111111111111',
      scopeId: '22222222-2222-4222-8222-222222222222',
      objectId: '33333333-3333-4333-8333-333333333333',
      returnTo: 'https://external.example/',
    }).toString();

    await page.goto(unsafe.href);

    await expect(page).toHaveURL(url);

    await expect(page.getByRole('button', { name: 'Set up my vault', exact: true })).toBeVisible();

    await page.goto('/en/home');

    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    await expect(page.getByRole('region', { name: 'Unlock your vault', exact: true })).toHaveCount(0);
  },
);
