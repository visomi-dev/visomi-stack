import type { Locator, Page } from '@playwright/test';

import { expect } from './fixtures';

export async function separated(first: Locator, second: Locator, horizontal = false): Promise<void> {
  await expect
    .poll(async () => {
      const [before, after] = await Promise.all([first.boundingBox(), second.boundingBox()]);

      if (!before || !after) {
        return -1;
      }

      return horizontal ? after.x - before.x - before.width : after.y - before.y - before.height;
    })
    .toBeGreaterThanOrEqual(12);
}

export async function reviewSizes(page: Page, check: () => Promise<void>): Promise<void> {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });

    for (const dark of [false, true]) {
      const toggle = page.locator('button[app-theme-switcher]');

      await expect(toggle).toBeEnabled();

      const selected = await toggle.getAttribute('aria-pressed');

      if (selected !== String(dark)) {
        await toggle.click();
      }

      await expect(toggle).toHaveAttribute('aria-pressed', String(dark));

      await page.evaluate(() => document.fonts.ready);

      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

      expect(overflow).toBeLessThanOrEqual(1);

      await check();
    }
  }
}
