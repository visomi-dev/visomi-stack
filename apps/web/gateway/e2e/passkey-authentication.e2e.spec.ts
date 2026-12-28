import { randomUUID } from 'node:crypto';

import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { authenticator } from '@visomi-stack/dev-testing';

import { expect, authTest as test } from './fixtures/http';
import { waitForCode } from './support/auth-mail-code';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eGateway}`;

test(
  'uses inherited sessions for valid passkey signup, logout and sign-in through /api',
  { tag: ['@gateway', '@session', '@passkeys'] },
  async ({ request }) => {
    const initial = await request.get('/api/auth/session');
    const anonymous = await initial.json();
    const before = await request.storageState();
    const headers = { origin, 'x-csrf-token': anonymous.csrfToken };
    const email = `${randomUUID()}@example.test`;
    const begin = await request.post('/api/auth/passkeys/registration/options', { headers, data: { email } });
    const pending = await begin.json();
    const device = authenticator();
    const registered = await request.post('/api/auth/passkeys/registration/verify', {
      headers,
      data: {
        challengeId: pending.challengeId,
        response: device.register(pending.options.challenge, origin, '127.0.0.1'),
      },
    });
    let identity = await registered.json();
    const code = await waitForCode(email, 'Verify your email');
    const verified = await request.post('/api/auth/email/verify', {
      headers: { origin, 'x-csrf-token': identity.csrfToken },
      data: { flowId: identity.flowId, code },
    });

    expect(verified.status()).toBe(200);
    const result1 = await verified.json();

    identity = result1;
    const after = await request.storageState();

    expect(initial.status()).toBe(200);
    expect(anonymous.authenticated).toBe(false);
    expect(begin.status()).toBe(200);
    expect(registered.status()).toBe(201);
    expect(after.cookies[0].value).not.toBe(before.cookies[0].value);
    expect(after.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    const protectedResponse = await request.get('/api/auth/passkeys');

    expect(protectedResponse.status()).toBe(200);
    const logout = await request.post('/api/auth/logout', {
      headers: { origin, 'x-csrf-token': identity.csrfToken },
      data: {},
    });

    expect(logout.status()).toBe(204);
    const revoked = await request.get('/api/auth/passkeys', {
      headers: { cookie: `${after.cookies[0].name}=${after.cookies[0].value}` },
    });

    expect(revoked.status()).toBe(401);
    const nextSession = await request.get('/api/auth/session');
    const state = await nextSession.json();
    const loginHeaders = { origin, 'x-csrf-token': state.csrfToken };
    const options = await request.post('/api/auth/passkeys/authentication/options', {
      headers: loginHeaders,
      data: {},
    });
    const challenge = await options.json();
    const login = await request.post('/api/auth/passkeys/authentication/verify', {
      headers: loginHeaders,
      data: {
        challengeId: challenge.challengeId,
        response: device.authenticate(challenge.options.challenge, origin, '127.0.0.1', { userId: identity.user.id }),
      },
    });
    const loggedIn = await login.json();

    expect(login.status()).toBe(200);
    expect(loggedIn).toMatchObject({ authenticated: true, user: { id: identity.user.id } });
  },
);
