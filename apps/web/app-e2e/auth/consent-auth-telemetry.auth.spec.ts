import { expect, logout, signup, test } from './support/fixtures';
import { requests } from './support/consent-requests';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

const area = { tag: ['@consent', '@telemetry'] };

test('emits flow outcomes with consent and detects unexpected session loss', area, async ({ page }) => {
  const observed = requests(page);
  const activity = () =>
    observed.filter(
      ({ path, payload }) => path === '/telemetry/activity' && (payload as { kind?: string })?.kind !== 'usage',
    );

  await signup(page);

  await logout(page);

  expect(activity()).toEqual([]);

  await page.evaluate((key) => localStorage.setItem(key, 'accept:0-0-0-1'), browserConsentKey);

  const email = await signup(page);

  await expect.poll(() => activity().map(({ status }) => status)).toEqual([202, 202]);

  expect(activity().map(({ payload }) => payload)).toEqual([
    { kind: 'flow', flow: 'signup', outcome: 'success', durationMs: expect.any(Number) },
    { kind: 'flow', flow: 'email_verify', outcome: 'success', durationMs: expect.any(Number) },
  ]);
  expect(JSON.stringify(activity())).not.toContain(email);

  await logout(page);

  await page.reload();

  await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

  expect(activity()).toHaveLength(2);

  await signup(page);

  await expect.poll(() => activity().length).toBe(4);

  const lost = page.waitForResponse(
    (response) =>
      response.url().endsWith('/telemetry/activity') && response.request().postDataJSON()?.kind === 'session_lost',
  );

  await page.context().clearCookies();

  await page.reload();

  await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();

  const response = await lost;

  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON()).toEqual({ kind: 'session_lost' });
});
