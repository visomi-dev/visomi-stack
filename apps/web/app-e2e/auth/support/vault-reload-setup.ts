import type { Page } from '@playwright/test';

import { saveRecoveryWords, expect, signup, vaultPage } from './fixtures';

export const note = 'Synthetic note already opened before reload';

export const vaultPath = '/en/';

export async function setupVault(page: Page) {
  await page.goto(vaultPage(vaultPath));

  await page.getByRole('button', { name: 'Set up my vault', exact: true }).click();
}

export async function saveNote(page: Page) {
  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

  await expect(page.getByLabel('Your note', { exact: true })).toBeEditable();

  const [publication] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/sync/push')),
    page.getByLabel('Your note', { exact: true }).fill(note),
  ]);

  expect(publication.ok()).toBe(true);
}

export async function setupPinVault(page: Page) {
  await page.addInitScript(() => Object.defineProperty(navigator, 'credentials', { value: undefined }));

  await signup(page);

  await setupVault(page);

  await page.getByRole('button', { name: 'Use a PIN on this device', exact: true }).click();

  await page.getByLabel('Local unlock PIN', { exact: true }).fill('048261');

  await page.getByLabel('Confirm your new PIN', { exact: true }).fill('048261');

  await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

  await saveRecoveryWords(page);

  await expect(page.getByLabel('Your note', { exact: true })).toBeVisible();
}
