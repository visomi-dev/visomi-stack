import { randomUUID } from 'node:crypto';

import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import type { APIRequestContext } from '@playwright/test';
import { authenticator, readMailCode } from '@visomi-stack/dev-testing';

import { expect } from '../fixtures/http';

const origin = `http://127.0.0.1:${resolvePorts().ports.e2eApi}`;

export const rpId = '127.0.0.1';

export const marker = 'SYNTHETIC_PRIVATE_AUTH_MARKER_42e8';

export async function session(request: APIRequestContext) {
  const response = await request.get('/auth/session');
  const result = await response.json();

  expect(response.status()).toBe(200);

  return result as { authenticated: boolean; csrfToken: string; user: { id: string } | null };
}

export async function enroll(request: APIRequestContext, token: string, device = authenticator()) {
  const headers = { origin, 'x-csrf-token': token };
  const state = await session(request);
  const email = `${randomUUID()}@example.test`;
  const begin = await request.post('/auth/passkeys/registration/options', {
    headers,
    data: state.authenticated ? {} : { email },
  });
  const options = await begin.json();

  expect(begin.status()).toBe(200);
  const response = device.register(options.options.challenge, origin, rpId);
  const verify = await request.post('/auth/passkeys/registration/verify', {
    headers,
    data: { challengeId: options.challengeId, response, label: marker },
  });
  let result = await verify.json();

  expect(verify.status()).toBe(201);

  if (result.access === 'unverified') {
    const code = await readMailCode(email);
    const verified = await request.post('/auth/email/verify', {
      headers: { origin, 'x-csrf-token': result.csrfToken },
      data: { flowId: result.flowId, code },
    });

    expect(verified.status()).toBe(200);
    const result1 = await verified.json();

    result = result1;
  }

  return { device, result, response, challengeId: options.challengeId };
}
