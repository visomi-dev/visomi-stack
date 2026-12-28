import { appPage, authPage, expect, test } from './support/fixtures';
import { observeGoogleProgress } from './support/google-progress';
import { mockGoogle, gate, enabledGoogle, googleFlow } from './support/google-provider-fixture';

const area = { tag: '@google' };

for (const path of ['sign-in', 'sign-up']) {
  test(`keeps Google progress during cross-host navigation from ${path}`, area, async ({ page, browserName }) => {
    const handoff = gate();
    const responded = gate();
    const handoffUrl = appPage('/session/start?target=%2Fen%2Fhome');

    await page.setViewportSize({ width: 320, height: 844 });

    await page.route('**/api/auth/providers', (route) => route.fulfill({ json: enabledGoogle }));

    await page.route('**/api/auth/google/start', (route) => route.fulfill({ status: 201, json: googleFlow }));

    await page.route('https://accounts.google.com/gsi/client?**', (route) =>
      route.fulfill({ contentType: 'application/javascript', body: `(${mockGoogle.toString()})();` }),
    );

    await page.route('**/api/auth/google/complete', (route) =>
      route.fulfill({
        json: {
          access: 'full',
          authenticated: true,
          user: { id: 'synthetic-google', email: 'google@example.test', emailVerified: true },
          method: 'google',
          nextStep: null,
          csrfToken: 'synthetic-csrf',
        },
      }),
    );

    await page.route(handoffUrl, async (route) => {
      await handoff.promise;

      await route.fulfill({ status: 204 });

      responded.release();
    });

    const source = authPage(`/en/${path}`);
    const google = page.getByRole('button', { name: 'Synthetic Google account', exact: true });
    const progress = page.locator('app-google-progress [aria-live="polite"]').filter({
      hasText: 'Signing in with Google…',
    });
    const next = page.getByRole('button', { name: 'Continue', exact: true });

    try {
      await page.goto(source);

      await expect(google).toBeVisible();

      await page.evaluate(() => document.fonts.ready);

      const observer = await observeGoogleProgress(page, browserName);
      const started = page.waitForRequest(handoffUrl);

      await google.click({ noWaitAfter: true });

      const request = await started;

      expect(request.isNavigationRequest()).toBe(true);
      expect(page.url()).toBe(source);

      await expect.poll(observer.sample()).toEqual({
        progress: ['Signing in with Google…'],
        headingFocused: true,
        descriptionVisible: false,
        loaderVisible: true,
        headerLayout: observer.initial.headerLayout,
        mainButtons: [],
        outsideButtons: observer.initial.outsideButtons,
      });

      await test.step('recover the still-open document', async () => {
        await observer.stopChromiumNavigation();

        handoff.release();

        await responded.promise;

        // Trigger the restore event regardless of the browser's bfcache eligibility under automation.
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      });

      await expect(progress).toBeHidden();

      await expect(next).toBeEnabled();

      await expect.poll(observer.sample()).toMatchObject({
        descriptionVisible: true,
        loaderVisible: false,
        headerLayout: observer.initial.headerLayout,
      });
    } finally {
      handoff.release();
    }
  });
}
