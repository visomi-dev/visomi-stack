import type { Locator, Page } from '@playwright/test';

import { expect, test } from './fixtures';

export async function checkBusy(page: Page, button: Locator, endpoint: string, screenshot: string): Promise<void> {
  await expect(button).toBeEnabled();

  await page.evaluate(() => document.fonts.ready);

  const before = await button.boundingBox();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;

  await page.route(`**/api/auth/${endpoint}`, async (route) => {
    requests++;

    await gate;

    await route.fulfill({ status: 400, json: { error: 'invalid_credentials' } });
  });

  try {
    await button.click();

    await expect(button).toHaveAttribute('aria-busy', 'true');

    await expect(button).toBeDisabled();

    await expect.poll(() => requests).toBe(1);

    await expect(page.locator('button[aria-busy="true"]')).toHaveCount(1);

    await expect(page.locator('app-auth-feedback [appUI="loader"]')).toHaveCount(0);

    await expect(
      page.locator('app-auth-feedback [aria-live="polite"]').filter({ hasText: /Working|Procesando/ }),
    ).toHaveCount(1);

    const during = await button.boundingBox();

    expect(during?.width).toBe(before?.width);
    expect(during?.height).toBe(before?.height);

    await expect(button).toHaveAttribute('data-busy-spinner', 'true');

    const indicator = await button.evaluate((element) => {
      const style = getComputedStyle(element, '::after');

      return { mask: style.maskImage, visibility: style.visibility, width: style.width, height: style.height };
    });

    expect(indicator.mask).toMatch(/isotype|visomi-loader/);
    expect(indicator.visibility).toBe('visible');
    expect(indicator.width).toBe('16px');
    expect(indicator.height).toBe('16px');

    await button.evaluate((element: HTMLButtonElement) => element.click());

    expect(requests).toBe(1);

    await page.screenshot({ path: test.info().outputPath(screenshot), animations: 'disabled' });
  } finally {
    release();
  }

  await expect(button).toHaveAttribute('aria-busy', 'false');

  if (endpoint === 'challenges/resend') {
    await expect(button).toBeDisabled();

    await page.clock.fastForward(61_000);
  }

  await expect(button).toBeEnabled();

  await expect(page.locator('[data-action-error]')).toBeFocused();
}

export function describeFormProgress(register: (locale: string) => void): void {
  for (const locale of ['en', 'es']) {
    for (const theme of ['light', 'dark'] as const) {
      test.describe(`${locale} ${theme} form progress`, () => {
        test.beforeEach(async ({ page }) => {
          await page.setViewportSize({ width: theme === 'light' ? 320 : 1280, height: 900 });

          await page.emulateMedia({
            colorScheme: theme,
            reducedMotion: theme === 'light' ? 'reduce' : 'no-preference',
          });
        });

        register(locale);
      });
    }
  }
}
