import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { expect, signup, test } from './support/fixtures';

test('keeps the session when opening Home from another site and reloading', { tag: '@session' }, async ({ page }) => {
  await signup(page);

  const home = new URL('/app/en/home', page.url()).href;
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<a href="${home}">Open Home</a>`);
  });

  try {
    // The app uses localhost. A different port on localhost would still be same-site.
    server.listen(0, '127.0.0.1');

    await once(server, 'listening');

    const { port } = server.address() as AddressInfo;

    await page.goto(`http://127.0.0.1:${port}`);

    const [document] = await Promise.all([
      page.waitForResponse((response) => response.url() === home && response.request().isNavigationRequest()),
      page.getByRole('link', { name: 'Open Home', exact: true }).click(),
    ]);
    const heading = page.getByRole('heading', { name: 'Home', exact: true });

    expect(document.status()).toBe(200);
    expect(document.request().redirectedFrom()).toBeNull();

    await expect(page).toHaveURL(home);

    await expect(heading).toBeVisible();

    const reloaded = await page.reload();

    expect(reloaded?.status()).toBe(200);

    await expect(page).toHaveURL(home);

    await expect(heading).toBeVisible();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
