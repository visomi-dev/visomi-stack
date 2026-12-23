import { expect, signup, test, vaultPage } from './support/fixtures';

test(
  'keeps the recovery button under the pointer when the first sync finishes',
  { tag: ['@recovery', '@sync'] },
  async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));

    const pin = '048261';

    await signup(page);

    await page.goto(vaultPage('/en/'));

    await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();

    await page.getByRole('button', { name: 'Use a PIN on this device', exact: true }).click();

    await page.getByLabel('Local unlock PIN', { exact: true }).fill(pin);

    await page.getByLabel('Confirm your new PIN', { exact: true }).fill(pin);

    await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

    let releaseSync!: () => void;
    const holdSync = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });
    let syncResponseStatus: number | undefined;

    await page.route('**/sync/pull', async (route) => {
      const response = await route.fetch();

      syncResponseStatus = response.status();

      await holdSync;

      await route.fulfill({ response });
    });

    try {
      await page.getByRole('checkbox', { name: 'I saved all 12 words', exact: true }).check();

      await page.getByRole('button', { name: 'Confirm vault backup', exact: true }).click();

      const sync = page.getByRole('button', { name: 'Sync to edit', exact: true });
      const access = page.getByRole('region', { name: 'Vault access', exact: true });
      const recoveryPin = access.getByLabel('Confirm local PIN', { exact: true });
      const save = access.getByRole('button', { name: 'Save new recovery words', exact: true });

      await expect(sync).toBeVisible();

      await access.getByText('Manage recovery words', { exact: true }).click();

      await recoveryPin.fill(pin);

      await expect(save).toBeEnabled();

      await expect.poll(() => syncResponseStatus).toBe(200);

      await save.scrollIntoViewIfNeeded();

      const before = await save.boundingBox();

      expect(before).not.toBeNull();

      const { x, y, width, height } = before!;

      await page.mouse.move(x + width / 2, y + height / 2);

      await page.mouse.down();

      releaseSync();

      await expect(sync).toBeHidden();

      await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

      const after = await save.boundingBox();

      await page.mouse.up();

      const started = await recoveryPin.evaluateAll((inputs) =>
        inputs.every((input) => (input as HTMLInputElement).value === ''),
      );

      await test.step(`Save button y: ${y} → ${after?.y}; enrollment started: ${started}`, async () => {
        expect(after?.y).toBe(y);
      });

      await expect(page.locator('[data-vault-recovery-words] li')).toHaveCount(12);
    } finally {
      releaseSync();
    }
  },
);
