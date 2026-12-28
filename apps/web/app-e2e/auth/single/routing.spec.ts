import { localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import type { APIRequestContext } from '@playwright/test';

import { appPage, authPage, expect, sitePage, test, vaultPage } from '../support/fixtures';
import { navigateFromDocument } from '../support/redirect-document';

const afterMoved = (url: string) => new URL(url).pathname.replace(/^\/app\//, '/moved/');

test(
  'redirects flat paths and retired hosts with a fresh cache-clearing hop',
  {
    tag: ['@sign-in', '@shell', '@vault-setup'],
  },
  async ({ page, context }) => {
    const { ports } = resolvePorts();
    const old = localWebOrigins(ports.e2eAuthSingle);
    const query = '?sample=synthetic';

    await expectRedirect(
      context.request,
      appPage('/es/sign-in') + query,
      new URL(authPage('/es/sign-in')).pathname + query,
    );

    await expectRedirect(
      context.request,
      appPage('/es/unlock') + query,
      new URL(vaultPage('/es/unlock')).pathname + query,
    );

    const retired = [
      [`${old.AUTH_ORIGIN}/app/es/auth/sign-in`, authPage('/es/sign-in')],
      [`${old.APP_ORIGIN}/app/es/home`, appPage('/es/home')],
      [`${old.VAULT_ORIGIN}/app/es/vault/unlock`, vaultPage('/es/unlock')],
    ] as const;

    for (const [previous, target] of retired) {
      const moved = sitePage(afterMoved(target)) + query;

      await expectRedirect(context.request, previous + query, moved);

      const migration = await expectRedirect(context.request, moved, new URL(target).pathname + query);

      expect(migration.headers()['clear-site-data']).toBe('"cache"');
    }

    const current = authPage('/en/sign-in');
    const oldSignIn = `${old.AUTH_ORIGIN}/en/sign-in`;
    const moved = sitePage(afterMoved(current));

    // Replay the cached destination once. Check the clearing header through the
    // API request above, since the browser may expose only provisional headers.
    await context.route(current, (route) => navigateFromDocument(route, oldSignIn), { times: 1 });

    const migration = page.waitForResponse(moved);

    await page.goto(current, { waitUntil: 'commit' });

    const hop = await migration;

    expect(hop.status()).toBe(302);

    await expect(page).toHaveURL(current);

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();
  },
);

async function expectRedirect(request: APIRequestContext, source: string, target: string) {
  const response = await request.get(source, { maxRedirects: 0 });

  expect(response.status()).toBe(302);
  expect(response.headers()).toMatchObject({ location: target, 'cache-control': 'no-store' });

  return response;
}
