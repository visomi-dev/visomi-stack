import { randomUUID } from 'node:crypto';

import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { readMailCode } from '@visomi-stack/dev-testing';

import { expect, authTest as test } from './fixtures/http';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eApi}`;

test(
  'verifies a password signup and requires its second factor through the compiled host',
  { tag: ['@pwd-auth', '@otp', '@telemetry'] },
  async ({ request, telemetry: telemetryFiles }) => {
    const email = `${randomUUID()}@example.test`;
    const password = 'Synthetic e2e password 42!'; // ggignore
    const initial = await request.get('/auth/session');
    const state = await initial.json();
    const signup = await request.post('/auth/password/sign-up', {
      headers: { origin, 'x-csrf-token': state.csrfToken },
      data: { email, password },
    });
    const pending = await signup.json();

    expect(signup.status()).toBe(201);
    expect(pending.access).toBe('unverified');
    const denied = await request.get('/auth/methods');

    expect(denied.status()).toBe(403);
    const signupCode = await readMailCode(email);
    const verification = await request.post('/auth/email/verify', {
      headers: { origin, 'x-csrf-token': pending.csrfToken },
      data: { flowId: pending.flowId, code: signupCode },
    });
    const verified = await verification.json();

    expect(verification.status()).toBe(200);
    expect(verified.access).toBe('full');
    const logout = await request.post('/auth/logout', {
      headers: { origin, 'x-csrf-token': verified.csrfToken },
      data: {},
    });

    expect(logout.status()).toBe(204);
    const next = await request.get('/auth/session');
    const anonymous = await next.json();
    const headers = { origin, 'x-csrf-token': anonymous.csrfToken };
    const start = await request.post('/auth/password/sign-in', { headers, data: { email, password } });
    const challenge = await start.json();

    expect(start.status()).toBe(202);
    const stillDenied = await request.get('/auth/methods');

    expect(stillDenied.status()).toBe(401);
    const loginCode = await readMailCode(email);
    const login = await request.post('/auth/password/verify', {
      headers,
      data: { flowId: challenge.flowId, factor: { kind: 'email', code: loginCode } },
    });
    const signedIn = await login.json();

    expect(login.status()).toBe(200);
    expect(signedIn).toMatchObject({ access: 'full', method: 'password', user: { id: verified.user.id } });
    const telemetry = await telemetryFiles.read();
    const exported = JSON.stringify(telemetry);

    for (const secret of [email, password, signupCode, loginCode, verified.user.id]) {
      expect(exported).not.toContain(secret);
    }
  },
);
