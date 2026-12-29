import { randomUUID } from 'node:crypto';

import { localSingleWebOrigin } from '@visomi-stack/dev-testing/loopback-origins';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import type { Page } from '@playwright/test';

import { appPage, authPage, expect, logout, signup, test } from '../support/fixtures';
import { navigateFromDocument } from '../support/redirect-document';

const google = (page: Page) => page.getByRole('button', { name: 'Continue with Google', exact: true });
const callbackPath = '/api/auth/google/callback';
const authorizeOrigin = 'https://accounts.google.com';

for (const [locale, label] of [
  ['en', 'Continue with Google'],
  ['es', 'Continuar con Google'],
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(
      `fits the Google logo and label at 320px in ${locale} and ${colorScheme}`,
      { tag: '@google' },
      async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 750 });

        await page.goto(authPage(`/${locale}/sign-in`));

        // Playwright Firefox drops the emulated color scheme on the first navigation.
        await page.emulateMedia({ colorScheme });

        const button = page.getByRole('button', { name: label, exact: true });
        const logo = button.locator('img');

        await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);

        await expect(button).toBeEnabled();

        await expect(logo).toBeVisible();

        await expect.poll(() => logo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

        await page.evaluate(() => document.fonts.ready);

        const dimensions = await logo.evaluate((image: HTMLImageElement) => {
          const { width, height } = image.getBoundingClientRect();

          return { width, height, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight };
        });

        expect(dimensions.width).toBe(20);
        expect(dimensions.height).toBeCloseTo(
          (dimensions.width * dimensions.naturalHeight) / dimensions.naturalWidth,
          1,
        );

        await expect(logo.locator('..')).toHaveCSS('column-gap', '10px');

        await expect(button.locator('img + span')).toHaveCSS('white-space', 'nowrap');

        const overflow = await button.evaluate((element) => element.scrollWidth - element.clientWidth);

        expect(overflow).toBeLessThanOrEqual(0);
      },
    );
  }
}

test(
  'completes Google login, linking and reauthentication through the API callback',
  { tag: '@google' },
  async ({ page, context }) => {
    test.slow();

    const origin = new URL(appPage('/en/')).origin;
    const foreignRequests: string[] = [];
    let subject = randomUUID();
    let email = `${subject}@gmail.com`;
    let outcome: 'success' | 'cancel' | 'error' = 'success';

    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());

      if (url.origin === origin) {
        await route.continue();

        return;
      }

      if (url.origin !== authorizeOrigin || url.pathname !== '/o/oauth2/v2/auth' || !request.isNavigationRequest()) {
        foreignRequests.push(url.origin);

        await route.abort();

        return;
      }

      const redirect = new URL(callbackPath, origin);

      expect(url.searchParams.get('redirect_uri')).toBe(redirect.href);
      expect(url.searchParams.get('response_type')).toBe('code');
      expect(url.searchParams.get('scope')).toBe('openid email');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
      expect(url.searchParams.get('nonce')).toMatch(/^[\w-]{43}$/);
      redirect.searchParams.set('state', url.searchParams.get('state')!);

      if (outcome === 'success') {
        const proof = {
          subject,
          email,
          nonce: url.searchParams.get('nonce'),
          challenge: url.searchParams.get('code_challenge'),
        };

        redirect.searchParams.set('code', Buffer.from(JSON.stringify(proof)).toString('base64url'));
      } else {
        redirect.searchParams.set('error', outcome === 'cancel' ? 'access_denied' : 'temporarily_unavailable');
      }

      await navigateFromDocument(route, redirect.href);
    });

    await page.goto(authPage('/en/sign-in'));

    await expect(page.locator('script[src*="accounts.google.com"]')).toHaveCount(0);

    outcome = 'cancel';

    await submitGoogle(page);

    await expect(page.getByRole('status').filter({ hasText: 'Google authentication was cancelled.' })).toBeVisible();

    outcome = 'error';

    await submitGoogle(page);

    await expect(
      page.getByRole('status').filter({ hasText: 'Google authentication could not continue.' }),
    ).toBeVisible();

    await expect(page).toHaveURL(authPage('/en/sign-in?googleResult=failed'));

    outcome = 'success';

    await submitGoogle(page);

    await expect(page).toHaveURL(appPage('/en/home'));

    const session = await context.request.get('/api/auth/session');
    const active = await session.json();

    expect(active).toMatchObject({ access: 'full', method: 'google' });

    await logout(page);

    subject = randomUUID();
    email = `${subject}@gmail.com`;

    await signup(page, email);

    await page.goto(authPage('/en/google/manage'));

    await submitGoogle(page);

    await expect(page).toHaveURL(authPage('/en/google/manage'));

    const methods = await context.request.get('/api/auth/methods');
    const available = await methods.json();

    expect(available.google).toHaveLength(1);

    await page.goto(authPage('/en/reauthenticate?returnTo=%2Fsecurity%2Fpassword'));

    await submitGoogle(page);

    await expect(page).toHaveURL(appPage('/en/security/password'));

    expect(foreignRequests).toEqual([]);
  },
);

test(
  'hides Google when the gateway has a client ID without a secret',
  { tag: '@google' },
  async ({ page, context }) => {
    const { e2eAuthSingleWithoutSecret: port } = resolvePorts().ports;
    const { SITE_ORIGIN: origin } = localSingleWebOrigin(port);
    const response = await context.request.get(`${origin}/api/auth/providers`);

    expect(response.ok()).toBe(true);

    const available = await response.json();

    expect(available).toMatchObject({ password: true, google: { enabled: false, clientId: null } });

    await page.goto(new URL(new URL(authPage('/en/sign-in')).pathname, origin).href);

    await expect(page.getByRole('link', { name: /password/i })).toBeVisible();

    await expect(google(page)).toHaveCount(0);
  },
);

async function submitGoogle(page: Page): Promise<void> {
  const [callback] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === callbackPath),
    google(page).click(),
  ]);

  expect(callback.status()).toBe(303);
  expect(callback.headers()).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  expect(callback.headers()['location']).toMatch(/^\/app\/en\//);
}
