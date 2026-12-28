import type { Page } from '@playwright/test';

import { expect } from './fixtures';

export const reviewNotice = (page: Page, url: URL) =>
  page
    .getByRole('link', { name: 'Review request', exact: true })
    .and(page.locator(`[href="${url.pathname}${url.search}"]`));

export async function selectPairingPin(page: Page) {
  const localPin = page.getByLabel('Local unlock PIN', { exact: true });
  const requestWithPasskey = page.getByRole('button', { name: 'Request pairing with a passkey', exact: true });

  // The passkey button is disabled while the browser's capability check is pending.
  await expect(localPin.or(requestWithPasskey)).toBeEnabled();

  const alternative = page.getByRole('button', { name: 'Use a PIN instead', exact: true });
  const visible = await alternative.isVisible();

  if (visible) {
    await alternative.click();
  }
}
