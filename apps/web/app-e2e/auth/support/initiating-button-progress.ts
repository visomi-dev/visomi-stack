import type { Page } from '@playwright/test';

import { address, authPage, password, test } from './fixtures';
import { checkBusy } from './form-progress';

async function fillSignupPassword(page: Page, path: string): Promise<void> {
  if (path === 'sign-up/password') {
    await page.locator('#account-password').fill(password);
  }
}

export function initiatingButtonProgress(locale: string, path: string, endpoint: string) {
  return async ({ page, browserName }: { page: Page; browserName: string }) => {
    // eslint-disable-next-line playwright/no-skipped-test -- WebAuthn coverage uses Chromium.
    test.skip(path === 'sign-up' && browserName !== 'chromium', 'Passkey browser coverage uses Chromium.');

    await page.goto(authPage(`/${locale}/${path}`));

    await page.locator('input[type="email"]').fill(address());

    await fillSignupPassword(page, path);

    await checkBusy(page, page.locator('button[type="submit"]'), endpoint, `${path.replaceAll('/', '-')}-busy.png`);
  };
}
