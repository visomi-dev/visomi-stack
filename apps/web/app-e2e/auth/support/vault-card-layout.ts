import type { Locator } from '@playwright/test';

import { expect } from './fixtures';

export async function expectCenteredCard(card: Locator): Promise<void> {
  await expect(card).toBeVisible();

  const offset = await card.evaluate((element) => {
    const cardBounds = element.getBoundingClientRect();
    const container = element.parentElement!.getBoundingClientRect();

    return Math.abs(cardBounds.left + cardBounds.width / 2 - (container.left + container.width / 2));
  });

  expect(offset).toBeLessThanOrEqual(1);
}
