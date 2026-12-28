import type { Page } from '@playwright/test';

import { vaultPage, expect, saveRecoveryWords } from './fixtures';

export const directory = vaultPage('/en/');

export const pin = '048261';

export const localPin = (page: Page) => page.getByLabel('Local unlock PIN', { exact: true });

export const confirmPin = (page: Page) => page.getByLabel('Confirm your new PIN', { exact: true });

export async function beginVault(page: Page, label: string) {
  await page.goto(directory);

  await setUpVaultWithPin(page, label);
}

export async function setUpVaultWithPin(page: Page, label: string) {
  await page.getByRole('button', { name: label, exact: true }).click();

  await page.getByRole('button', { name: /^Use a PIN (on this device|instead)$/ }).click();

  await localPin(page).fill(pin);

  await confirmPin(page).fill(pin);

  await page.getByRole('button', { name: 'Set up with PIN', exact: true }).click();

  // PIN derivation and enrollment challenges finish before the recovery key can be saved.
  await page.getByRole('heading', { name: 'Save your 12 words', exact: true }).waitFor({ timeout: 45_000 });

  await expect(page.getByRole('button', { name: 'Confirm vault backup', exact: true })).toBeDisabled();
}

export async function makeVault(page: Page, label: string, note: string) {
  await beginVault(page, label);

  const words = await saveRecoveryWords(page);

  await saveVaultNote(page, note);

  return { url: page.url(), words };
}

export async function saveVaultNote(page: Page, note: string) {
  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');

  const [stored] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/sync/push')),
    page.getByLabel('Your note', { exact: true }).fill(note),
  ]);

  expect(stored.ok()).toBe(true);

  await expect(page.locator('app-vault-sync-indicator').getByRole('status')).toHaveText('Vault synced');
}
