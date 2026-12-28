import { resolvePorts } from '@visomi-stack/dev-testing/ports';

import { expect, authTest as test } from './fixtures/http';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eGateway}`;

test(
  'serializes API authorization, CSRF and parser errors through the gateway handler',
  { tag: ['@gateway', '@api'] },
  async ({ request }) => {
    const denied = await request.get('/api/auth/passkeys');
    const deniedBody = await denied.json();
    const session = await request.get('/api/auth/session');
    const state = await session.json();
    const forbidden = await request.post('/api/auth/passkeys/registration/options', {
      headers: { origin, 'x-csrf-token': 'synthetic_invalid_csrf' },
      data: {},
    });
    const forbiddenBody = await forbidden.json();
    const malformed = await request.post('/api/auth/passkeys/registration/options', {
      headers: { origin, 'x-csrf-token': state.csrfToken, 'content-type': 'application/json' },
      data: '{',
    });
    const malformedBody = await malformed.json();

    expect(denied.status()).toBe(401);
    expect(deniedBody).toEqual({ error: 'authentication_required' });
    expect(forbidden.status()).toBe(403);
    expect(forbiddenBody).toEqual({ error: 'csrf_invalid' });
    expect(malformed.status()).toBe(400);
    expect(malformedBody).toEqual({ error: 'request_invalid' });
  },
);
