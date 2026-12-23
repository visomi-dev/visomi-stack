import { expect, signup, test } from './support/fixtures';

type ClassChanges = { observed: string[]; stripped: string[] };
type HydrationWindow = typeof window & { hydrationClassChanges: ClassChanges };

test(
  'keeps bound sidebar and account button classes through hydration',
  { tag: ['@shell', '@session'] },
  async ({ page }) => {
    await signup(page);

    await page.addInitScript(() => {
      const changes: ClassChanges = { observed: [], stripped: [] };
      const selectors = [
        { name: 'sidebar', selector: 'app-sidebar', boundClass: 'bg-zinc-50' },
        { name: 'account button', selector: 'button[popovertarget="workspace-account-popover"]', boundClass: 'w-full' },
      ];

      Object.assign(window, { hydrationClassChanges: changes });

      new MutationObserver((records) => {
        for (const { target } of records) {
          const element = target as Element;
          const control = selectors.find(({ selector }) => element.matches(selector));

          if (!control) {
            continue;
          }

          changes.observed.push(control.name);

          if (!element.classList.contains(control.boundClass)) {
            changes.stripped.push(control.name);
          }
        }
      }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });

    await page.reload();

    await expect
      .poll(() => page.evaluate(() => (window as HydrationWindow).hydrationClassChanges.observed))
      .toEqual(expect.arrayContaining(['sidebar', 'account button']));

    const stripped = await page.evaluate(() => (window as HydrationWindow).hydrationClassChanges.stripped);

    expect(stripped).toEqual([]);
  },
);

test(
  'keeps the Vault example link in place when Cloud example becomes available',
  { tag: '@shell' },
  async ({ page }) => {
    await signup(page);

    let markPolicyRequested!: () => void;
    let releasePolicy!: () => void;
    const policyRequested = new Promise<void>((resolve) => {
      markPolicyRequested = resolve;
    });
    const policyHeld = new Promise<void>((resolve) => {
      releasePolicy = resolve;
    });

    await page.route('**/api/example/cloud/policy', async (route) => {
      markPolicyRequested();

      await policyHeld;

      await route.continue();
    });

    const sidebar = page.locator('app-sidebar');
    const vault = sidebar.getByRole('link', { name: 'Vault example', exact: true });
    const cloud = sidebar.getByRole('link', { name: 'Cloud example', exact: true });
    const position = () => vault.evaluate((link) => link.getBoundingClientRect().y);
    let before: number;

    try {
      await page.reload();

      await policyRequested;

      await expect(vault).toBeVisible();

      await expect(cloud).toHaveCount(0);

      const initialPosition = await position();

      before = initialPosition;
    } finally {
      releasePolicy();
    }

    await expect(cloud).toBeVisible();

    const after = await position();

    expect(after).toBe(before);
  },
);
