import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { authenticationFixture, password } from './support/auth';

const redirect = 'http://127.0.0.1:43125/auth/return';
const verifier = 'v'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const state = 'synthetic-app-state';
const input = { app: 'desktop', redirect, challenge, state };
const invalid = { status: 401, data: { error: 'native_exchange_invalid' } };

describe('native sign-in', () => {
  const f = authenticationFixture({
    nativeAppsJson: JSON.stringify(
      ['desktop', 'other'].map((id) => ({ id, name: 'Synthetic App', returnUrls: ['http://127.0.0.1/auth/return'] })),
    ),
  });

  async function authorize(browser: Awaited<ReturnType<typeof f.client>>) {
    const response = await browser.call('POST', '/native/authorize', input);

    expect(response.status).toBe(200);

    const url = new URL(response.data.url);

    expect(url.origin + url.pathname).toBe(redirect);
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('code')).toMatch(/^[\w-]{43}$/);

    return { app: input.app, redirect, verifier, code: url.searchParams.get('code') };
  }

  it('binds the code to all inputs, checks CSRF and uses the code at most once under concurrency', async () => {
    const { browser } = await f.signup();
    const first = await f.client();
    const second = await f.client();
    const exchange = await authorize(browser);

    const foreignOrigin = await first.call('POST', '/native/exchange', exchange, { origin: 'https://example.test' });

    expect(foreignOrigin).toMatchObject({
      status: 403,
      data: { error: 'csrf_invalid' },
    });
    const missingCsrf = await first.call('POST', '/native/exchange', exchange, { 'x-csrf-token': '' });

    expect(missingCsrf).toMatchObject({
      status: 403,
      data: { error: 'csrf_invalid' },
    });

    for (const mismatch of [
      { verifier: 'q'.repeat(43) },
      { verifier: 'short' },
      { app: 'other' },
      { redirect: 'http://127.0.0.1:43126/auth/return' },
    ]) {
      const attempt = await first.call('POST', '/native/exchange', { ...exchange, ...mismatch });

      expect(attempt).toMatchObject(invalid);
    }

    const attempts = await Promise.all([
      first.call('POST', '/native/exchange', exchange),
      second.call('POST', '/native/exchange', exchange),
    ]);

    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect(attempts.find(({ status }) => status === 401)).toMatchObject(invalid);
  });

  it.each(['expired code', 'revoked source', 'changed account version'])('rejects a %s', async (reason) => {
    const { browser, userId } = await f.signup();
    const app = await f.client();
    const exchange = await authorize(browser);

    switch (reason) {
      case 'expired code':
        await f.pool.query(
          "UPDATE auth_sessions SET expire = now() WHERE sid LIKE 'native-sign-in:%' AND sess->'principal'->>'id' = $1",
          [userId],
        );

        break;
      case 'revoked source': {
        const revoked = await browser.call('POST', '/logout', {});

        expect(revoked.status).toBe(204);
        break;
      }
      case 'changed account version':
        await f.pool.query('UPDATE auth_users SET auth_version = auth_version + 1 WHERE id = $1', [userId]);

        break;
    }

    const rejected = await app.call('POST', '/native/exchange', exchange);

    expect(rejected).toMatchObject(invalid);
  });

  it.each([
    ['android', 'android'],
    ['ios', 'ios'],
    ['macos', 'macos'],
    ['windows', 'windows'],
    ['linux', 'linux'],
    ['synthetic-unknown', 'web'],
    [undefined, 'web'],
  ])('records the allowlisted platform %s as %s and keeps revocation independent', async (header, platform) => {
    const { browser, email, userId } = await f.signup();
    const signedOut = await browser.call('POST', '/logout', {});

    expect(signedOut.status).toBe(204);

    await browser.call('GET', '/session');

    const pending = await browser.call('POST', '/password/sign-in', { email, password });

    expect(pending.status).toBe(202);
    const verified = await browser.call('POST', '/password/verify', {
      flowId: pending.data.flowId,
      factor: { kind: 'email', code: f.lastCode(email) },
    });

    expect(verified.status).toBe(200);
    const originalCookie = browser.cookie;
    const app = await f.client();
    const exchange = await authorize(browser);
    const result = await app.call('POST', '/native/exchange', exchange, header ? { 'x-client-platform': header } : {});

    expect(result).toMatchObject({ status: 200, data: { access: 'full', method: 'password', user: { id: userId } } });
    expect(app.cookie).not.toBe(originalCookie);
    expect(browser.cookie).toBe(originalCookie);

    const records = await f.pool.query(
      "SELECT sess->'passport'->'user' AS principal FROM auth_sessions WHERE sess->'passport'->'user'->>'id' = $1",
      [userId],
    );

    expect(records.rows).toHaveLength(2);
    expect(records.rows[0].principal).toMatchObject({ method: 'password', secondFactor: 'email' });
    expect(records.rows[1].principal).toEqual(records.rows[0].principal);

    // Simulate a session opened before platform metadata was introduced.
    await f.pool.query(
      "UPDATE auth_sessions SET sess = sess - 'platform' WHERE sess->'passport'->'user'->>'id' = $1 AND sess->>'platform' = 'web'",
      [userId],
    );

    const listed = await app.call('GET', '/sessions');
    const [current] = listed.data.sessions.filter((row: { current: boolean }) => row.current);
    const [other] = listed.data.sessions.filter((row: { current: boolean }) => !row.current);

    expect(current).toMatchObject({ platform });
    expect(other).toMatchObject({ platform: 'web' });
    expect(current.id).not.toBe(other.id);

    const revokedNative = await app.call('DELETE', `/sessions/${current.id}`);
    const browserSession = await browser.call('GET', '/session');

    expect(revokedNative.status).toBe(204);
    expect(browserSession.data.access).toBe('full');

    await app.call('GET', '/session');

    const replacement = await authorize(browser);

    const opened = await app.call('POST', '/native/exchange', replacement);
    const revokedBrowser = await browser.call('POST', '/logout', {});
    const nativeSession = await app.call('GET', '/session');

    expect(opened.status).toBe(200);
    expect(revokedBrowser.status).toBe(204);
    expect(nativeSession.data.access).toBe('full');
  });

  it('requires a fresh full browser session and rejects an unregistered redirect before issue', async () => {
    const { browser, userId } = await f.signup();
    const anonymous = await f.client();

    const unauthorized = await anonymous.call('POST', '/native/authorize', input);
    const unregistered = await browser.call('POST', '/native/authorize', {
      ...input,
      redirect: `${redirect}?invalid=1`,
    });

    expect(unauthorized.status).toBe(401);
    expect(unregistered).toMatchObject({
      status: 400,
      data: { error: 'native_request_invalid' },
    });

    await f.pool.query(
      "UPDATE auth_sessions SET sess = jsonb_set(sess, '{passport,user,authenticatedAt}', to_jsonb($2::bigint)) WHERE sess->'passport'->'user'->>'id' = $1",
      [userId, Date.now() - 600_000],
    );

    const stale = await browser.call('POST', '/native/authorize', input);

    expect(stale).toMatchObject({
      status: 401,
      data: { error: 'reauthentication_required' },
    });
  });
});
