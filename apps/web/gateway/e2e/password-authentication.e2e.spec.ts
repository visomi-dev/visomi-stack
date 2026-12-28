import { randomUUID } from 'node:crypto';

import { resolvePorts } from '@visomi-stack/dev-testing/ports';

import { expect, authTest as test } from './fixtures/http';
import { waitForCode } from './support/auth-mail-code';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eGateway}`;

test(
  'verifies a password signup and requires its second factor through the compiled host',
  { tag: ['@gateway', '@pwd-auth', '@otp'] },
  async ({ request, telemetry: telemetryFiles }) => {
    const email = `${randomUUID()}@example.test`;
    const password = 'Synthetic e2e password 42!'; // ggignore
    const initial = await request.get('/api/auth/session');
    const state = await initial.json();
    const signup = await request.post('/api/auth/password/sign-up', {
      headers: { origin, 'x-csrf-token': state.csrfToken },
      data: { email, password },
    });
    const pending = await signup.json();

    expect(signup.status()).toBe(201);
    expect(pending.access).toBe('unverified');
    const denied = await request.get('/api/auth/methods');

    expect(denied.status()).toBe(403);
    const signupCode = await waitForCode(email, 'Verify your email');
    const verification = await request.post('/api/auth/email/verify', {
      headers: { origin, 'x-csrf-token': pending.csrfToken },
      data: { flowId: pending.flowId, code: signupCode },
    });
    const verified = await verification.json();

    expect(verification.status()).toBe(200);
    expect(verified.access).toBe('full');
    const logout = await request.post('/api/auth/logout', {
      headers: { origin, 'x-csrf-token': verified.csrfToken },
      data: {},
    });

    expect(logout.status()).toBe(204);
    const next = await request.get('/api/auth/session');
    const anonymous = await next.json();
    const headers = { origin, 'x-csrf-token': anonymous.csrfToken };
    const start = await request.post('/api/auth/password/sign-in', { headers, data: { email, password } });
    const challenge = await start.json();

    expect(start.status()).toBe(202);
    const stillDenied = await request.get('/api/auth/methods');

    expect(stillDenied.status()).toBe(401);
    const loginCode = await waitForCode(email, 'Confirm your sign-in');
    const login = await request.post('/api/auth/password/verify', {
      headers,
      data: { flowId: challenge.flowId, factor: { kind: 'email', code: loginCode } },
    });
    const signedIn = await login.json();

    expect(login.status()).toBe(200);
    expect(signedIn).toMatchObject({ access: 'full', method: 'password', user: { id: verified.user.id } });
    const requestId = signup.headers()['x-request-id'];

    await expect
      .poll(async () => {
        const { logs, spans } = await telemetryFiles.read();
        const requestSpan = logs.find((log) => log.event === 'http.request' && log.requestId === requestId);

        return Boolean(
          requestSpan &&
          spans.some((span) => {
            const context = span.context as { traceId: string };
            const parent = span.parent as { spanId: string } | undefined;
            const attributes = span.attributes as Record<string, unknown>;

            return (
              span.name === 'job.execute' &&
              attributes.operation === 'mail.deliver' &&
              attributes.outcome === 'success' &&
              context.traceId === requestSpan.traceId &&
              parent?.spanId === requestSpan.spanId
            );
          }),
        );
      })
      .toBe(true);

    const telemetry = await telemetryFiles.read();
    const exported = JSON.stringify(telemetry);

    for (const secret of [email, password, signupCode, loginCode, verified.user.id]) {
      expect(exported).not.toContain(secret);
    }
  },
);
