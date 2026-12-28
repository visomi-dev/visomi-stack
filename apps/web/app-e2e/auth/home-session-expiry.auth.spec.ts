import { authClientHeaders, expect, expireSession, signup, test } from './support/fixtures';
import { firstDocument, observeHydration, hydrationSession } from './support/session-reload';
import { expectSignInRedirect } from './support/session-redirect';

test.beforeEach(async ({ context }) => {
  await observeHydration(context);
});

test(
  'Home reload redirects expired and anonymous sessions to sign-in with the Home return path',
  { tag: '@session' },
  async ({ page, browser }) => {
    const email = await signup(page);
    const homeUrl = page.url();

    await expireSession(email);

    const anonymous = await browser.newContext({ extraHTTPHeaders: authClientHeaders() });

    try {
      await observeHydration(anonymous);

      const visitor = await anonymous.newPage();

      for (const [tab, navigate] of [
        [page, () => page.reload()],
        [visitor, () => visitor.goto(homeUrl)],
      ] as const) {
        const document = firstDocument(tab, homeUrl);
        const [first] = await Promise.all([document, navigate()]);
        const session = await hydrationSession(tab);

        expectSignInRedirect(first.status(), first.headers()['location'], homeUrl);
        expect(session).toEqual({ status: 200, access: 'anonymous' });

        await expect(tab.getByRole('button', { name: 'Sign in with a passkey', exact: true })).toBeVisible();
      }
    } finally {
      await anonymous.close();
    }
  },
);
