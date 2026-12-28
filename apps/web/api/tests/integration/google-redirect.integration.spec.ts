import { createHash, randomUUID } from 'node:crypto';

import { OAuth2Client } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { authenticationFixture } from './support/auth';

const f = authenticationFixture({ singleOrigin: true, googleClientSecret: 'synthetic-provider-secret' });

type Browser = Awaited<ReturnType<typeof f.client>>;
type Intent = 'login' | 'link' | 'reauth';

let tokenNonce: string | null;
let tokenEmail: string;
let tokenSubject: string;

beforeEach(() => {
  tokenNonce = null;
  tokenEmail = `${randomUUID()}@gmail.com`;
  tokenSubject = randomUUID();
  vi.spyOn(OAuth2Client.prototype, 'getToken').mockResolvedValue({
    tokens: { id_token: 'synthetic-id-token' },
  } as never);
  vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
    getPayload: () => ({
      iss: 'https://accounts.google.com',
      nonce: tokenNonce,
      sub: tokenSubject,
      email: tokenEmail,
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 600,
    }),
  } as never);
});
afterEach(() => vi.restoreAllMocks());

async function start(browser: Browser, intent: Intent = 'login', returnTo?: string, signUp?: true) {
  const result = await browser.call('POST', '/google/start', { intent, locale: 'es', returnTo, signUp });

  expect(result.status).toBe(201);
  expect(Object.keys(result.data)).toEqual(['authorizationUrl']);
  const url = new URL(result.data.authorizationUrl);

  expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(url.searchParams.get('response_type')).toBe('code');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('scope')).toBe('openid email');
  expect(url.searchParams.get('prompt')).toBe('select_account');
  expect(url.searchParams.get('redirect_uri')).toBe(`${f.origin}/api/auth/google/callback`);
  expect(url.href).not.toContain('synthetic-provider-secret');
  const state = url.searchParams.get('state')!;
  const nonce = url.searchParams.get('nonce')!;

  expect(state).toMatch(/^[\w-]{43}$/);
  expect(nonce).toMatch(/^[\w-]{43}$/);
  tokenNonce = nonce;

  return { state, nonce, challenge: url.searchParams.get('code_challenge') };
}

async function callback(browser: Browser, query: Record<string, string>, cookie = browser.cookie) {
  const result = await browser.call('GET', `/google/callback?${new URLSearchParams(query)}`, undefined, {
    cookie,
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  });

  expect(result.status).toBe(303);
  expect(result.response.headers.get('cache-control')).toBe('no-store');
  expect(result.response.headers.get('referrer-policy')).toBe('no-referrer');
  const location = result.response.headers.get('location');

  expect(location).toMatch(/^\/app\/(en|es)\//);
  expect(location).not.toContain('synthetic-code');
  expect(location).not.toContain('synthetic-id-token');

  if (query['state']) {
    expect(location).not.toContain(query['state']);
  }

  return { ...result, location };
}

const code = 'synthetic-code';

describe('single-origin Google redirect authentication', () => {
  it('accepts a top-level cross-site GET with the session cookie, exchanges PKCE and rotates the login session', async () => {
    const browser = await f.client();
    const original = browser.cookie;
    const pending = await start(browser, 'login', '/vault/db-example');
    const result = await callback(browser, { state: pending.state, code });

    expect(result.location).toBe('/app/es/vault/db-example');
    expect(result.response.headers.get('set-cookie')).toMatch(/;\s*HttpOnly;\s*SameSite=Lax/i);
    expect(browser.cookie).not.toBe(original);
    const [exchange] = vi.mocked(OAuth2Client.prototype.getToken).mock.calls[0];

    expect(exchange).toMatchObject({ code, codeVerifier: expect.any(String) });
    const { codeVerifier } = exchange as { codeVerifier: string };

    expect(createHash('sha256').update(codeVerifier).digest('base64url')).toBe(pending.challenge);
    const session = await browser.call('GET', '/session');

    expect(session.data).toMatchObject({ access: 'full', method: 'google' });
    const retired = await browser.call('GET', '/session', undefined, { cookie: original });

    expect(retired.data.authenticated).toBe(false);
    expect(OAuth2Client.prototype.getToken).toHaveBeenCalledOnce();
  });

  it('links and reauthenticates the same identity and returns to the requested page', async () => {
    const { browser, userId } = await f.signup();
    const link = await start(browser, 'link');
    const linked = await callback(browser, { state: link.state, code });

    expect(linked.location).toBe('/app/es/auth/google/manage');
    const methods = await browser.call('GET', '/methods');

    expect(methods.data.google).toHaveLength(1);

    await browser.call('GET', '/session');

    const reauth = await start(browser, 'reauth', '/security/passkeys');
    const refreshed = await callback(browser, { state: reauth.state, code });
    const session = await browser.call('GET', '/session');

    expect(refreshed.location).toBe('/app/es/security/passkeys');
    expect(session.data).toMatchObject({ access: 'full', user: { id: userId } });
  });

  it('resumes extra email verification through the session without a flow ID on the redirect', async () => {
    tokenEmail = `${randomUUID()}@example.test`;
    const browser = await f.client();
    const pending = await start(browser, 'login', '/account');
    const result = await callback(browser, { state: pending.state, code });

    expect(result.location).toBe('/app/es/auth/google/verify-email');
    const lookup = await browser.call('GET', '/google/pending');

    expect(lookup.data).toMatchObject({ flowId: expect.any(String), returnTo: '/account' });
    const foreignBrowser = await f.client();
    const foreign = await foreignBrowser.call('GET', '/google/pending');

    expect(foreign.data).toBeNull();
    const verified = await browser.call('POST', '/google/email/verify', {
      flowId: lookup.data.flowId,
      code: f.lastCode(tokenEmail),
    });

    expect(verified.data).toMatchObject({ access: 'full', method: 'google' });
  });

  it('supports concurrent flows and rejects missing, wrong, foreign and replayed states', async () => {
    const browser = await f.client();
    const foreign = await f.client();
    const [first, second] = await Promise.all([start(browser, 'login', undefined, true), start(browser)]);

    expect(first.state).not.toBe(second.state);

    for (const query of [
      { code },
      { code, state: 'w'.repeat(43) },
      { code, error: 'access_denied', state: first.state },
    ]) {
      const invalid = await callback(browser, query as Record<string, string>);

      expect(invalid.location).toBe('/app/en/auth/sign-in?googleResult=failed');
    }

    const forged = await callback(foreign, { state: first.state, code });

    expect(forged.location).toBe('/app/en/auth/sign-in?googleResult=failed');
    const cancelled = await callback(browser, { state: first.state, error: 'access_denied' });

    expect(cancelled.location).toBe('/app/es/auth/sign-up?googleResult=cancelled');
    const replay = await callback(browser, { state: first.state, code });

    expect(replay.location).toBe('/app/en/auth/sign-in?googleResult=failed');
    expect(OAuth2Client.prototype.getToken).not.toHaveBeenCalled();
    tokenNonce = second.nonce;
    const completed = await callback(browser, { state: second.state, code });

    expect(completed.location).toBe('/app/es/home');
    expect(OAuth2Client.prototype.getToken).toHaveBeenCalledOnce();
  });

  it('rejects expired flows and ignores unsafe return paths', async () => {
    const browser = await f.client();
    const expired = await start(browser, 'login', '//outside.example.test');

    await f.pool.query(
      `update auth_flows set created_at = now() - interval '1 day', expires_at = now() - interval '1 hour'
       where session_id = (select sid from auth_sessions where sess->>'csrf' = $1)`,
      [browser.csrf],
    );

    const expiration = await callback(browser, { state: expired.state, code });

    expect(expiration.location).toBe('/app/es/auth/sign-in?googleResult=failed');
    expect(OAuth2Client.prototype.getToken).not.toHaveBeenCalled();
    const safe = await start(browser, 'login', 'https://outside.example.test/account');
    const destination = await callback(browser, { state: safe.state, code });

    expect(destination.location).toBe('/app/es/home');
  });

  it.each(['nonce', 'timeout', 'provider'] as const)(
    'scrubs %s failures and burns the state before exchange',
    async (failure) => {
      const browser = await f.client();
      const pending = await start(browser);

      if (failure === 'nonce') {
        tokenNonce = 'wrong-nonce';
      } else {
        vi.mocked(OAuth2Client.prototype.getToken).mockRejectedValueOnce(
          Object.assign(new Error('synthetic-raw-provider-error'), {
            code: failure === 'timeout' ? 'ETIMEDOUT' : '400',
          }),
        );
      }

      const result = await callback(browser, { state: pending.state, code });

      expect(result.location).toBe('/app/es/auth/sign-in?googleResult=failed');
      const body = await result.response.text();

      expect(body).not.toContain('synthetic-raw-provider-error');
      const replay = await callback(browser, { state: pending.state, code });
      const session = await browser.call('GET', '/session');

      expect(replay.location).toBe('/app/en/auth/sign-in?googleResult=failed');
      expect(session.data.authenticated).toBe(false);
      expect(OAuth2Client.prototype.getToken).toHaveBeenCalledOnce();
    },
  );
});
