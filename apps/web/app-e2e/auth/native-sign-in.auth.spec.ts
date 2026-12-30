import { createHash, randomBytes } from 'node:crypto';

import { request } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';

import {
  appPage,
  authClientHeaders,
  authPage,
  expect,
  logout,
  password,
  signup,
  test,
  vaultPage,
} from './support/fixtures';

test('creates a separate native session after browser confirmation', { tag: '@session' }, async ({ page }) => {
  const email = await signup(page);

  await logout(page);

  const auth = new URL(authPage('/en/')).origin;
  const redirect = 'https://native-return.example.test/auth/return';
  const app = 'desktop';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(18).toString('base64url');
  const query = { app, redirect, challenge, state };
  const signIn = `${auth}/en/native/sign-in`;
  const authorizations: string[] = [];

  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().endsWith('/api/auth/native/authorize')) {
      authorizations.push(outgoing.url());
    }
  });

  await page.route(`${redirect}?**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>App return</h1>' }),
  );

  await page.goto(`${signIn}?${new URLSearchParams(query)}`);

  await expect(page.getByRole('heading', { name: 'Sign-in options' })).toBeVisible();

  await page.getByRole('link', { name: 'Use a password', exact: true }).click();

  await page.getByLabel('Email address', { exact: true }).fill(email);

  await page.getByLabel('Password', { exact: true }).fill(password);

  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Confirm your sign-in' })).toBeVisible();

  const verification = await readMailCode(email);

  await page.getByLabel('Verification code', { exact: true }).fill(verification);

  const confirm = page.getByRole('button', { name: 'Continue to Visomi Desktop', exact: true });

  await expect(confirm).toBeEnabled();

  await expect(page.getByText(email, { exact: false })).toBeVisible();

  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual(query);
  expect(authorizations).toHaveLength(0);

  await confirm.click();

  await expect(page.getByRole('heading', { name: 'App return' })).toBeVisible();

  const callback = new URL(page.url());

  expect(callback.searchParams.get('state')).toBe(state);

  const data = { app, redirect, code: callback.searchParams.get('code'), verifier };
  const native = await request.newContext({ extraHTTPHeaders: authClientHeaders() });
  const replay = await request.newContext({ extraHTTPHeaders: authClientHeaders() });
  const exchange = async (client: typeof native) => {
    const session = await client.get(`${auth}/api/auth/session`);
    const { csrfToken } = await session.json();

    return client.post(`${auth}/api/auth/native/exchange`, {
      data,
      headers: { origin: auth, 'x-csrf-token': csrfToken, 'x-client-platform': 'linux' },
    });
  };

  try {
    const opened = await exchange(native);

    expect(opened.status()).toBe(200);
    const nativeSession = await opened.json();

    expect(nativeSession).toMatchObject({ access: 'full', method: 'password' });

    const rejected = await exchange(replay);

    expect(rejected.status()).toBe(401);
    const error = await rejected.json();

    expect(error).toMatchObject({ error: 'native_exchange_invalid' });

    for (const [origin, target] of [
      [new URL(appPage('/en/')).origin, '/en/home'],
      [new URL(vaultPage('/en/')).origin, '/en/'],
    ]) {
      await native.get(`${origin}/session/start?${new URLSearchParams({ target })}`);

      const session = await native.get(`${origin}/api/auth/session`);
      const snapshot = await session.json();

      expect(snapshot).toMatchObject({ access: 'full' });
    }

    await page.goto(appPage('/en/security/sessions'));

    await expect(page.getByText('Linux', { exact: true })).toBeVisible();

    await expect(page.getByText('Web', { exact: true })).toBeVisible();

    await page.goto(`${signIn}?${new URLSearchParams({ ...query, redirect: `${redirect}/unregistered` })}`);

    await expect(page.getByRole('alert')).toContainText('This app sign-in request couldn’t be verified.');

    await expect(confirm).toHaveCount(0);

    await expect(page).toHaveURL(new RegExp('/en/native/sign-in\\?'));

    expect(authorizations).toHaveLength(1);
  } finally {
    await Promise.all([native.dispose(), replay.dispose()]);
  }
});
