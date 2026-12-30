import { createHash } from 'node:crypto';

import { OAuth2Client } from 'google-auth-library';
import { describe, expect, it } from 'vitest';

import { googleContracts } from './contract';
import {
  authorizationRequest,
  googleDestination,
  googleReply,
  googleRetry,
  googleStateHash,
  googleVerifier,
} from './redirect';

describe('Google redirect protocol', () => {
  it('uses independent state and nonce values and a verifier bound to the session', () => {
    const secret = 'synthetic-session-key';
    const client = new OAuth2Client(
      'synthetic-client',
      'synthetic-secret',
      'https://stack.example.test/api/auth/google/callback',
    );
    const first = authorizationRequest(client, secret, 'first-session');
    const next = authorizationRequest(client, secret, 'first-session');
    const url = new URL(first.authorizationUrl);
    const state = url.searchParams.get('state')!;
    const verifier = googleVerifier(secret, 'first-session', state);

    expect(first.nonce).not.toBe(next.nonce);
    expect(first.stateHash).not.toBe(next.stateHash);
    expect(state).not.toBe(first.nonce);
    expect(first.stateHash).toBe(googleStateHash(secret, 'first-session', state));
    expect(first.stateHash).not.toBe(googleStateHash(secret, 'other-session', state));
    expect(verifier).not.toBe(googleVerifier(secret, 'other-session', state));
    expect(url.searchParams.get('code_challenge')).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(first.authorizationUrl).not.toContain('synthetic-secret');
    expect(first.authorizationUrl).not.toContain(verifier);
  });

  it.each([
    'code=one&code=two',
    'code=one&error=access_denied',
    'error=one&error=two',
    '',
    'code=',
    'state=again&code=one',
  ])('rejects ambiguous or missing OAuth response parameters %s', (query) => {
    expect(googleReply(new URLSearchParams(`state=${'x'.repeat(43)}&${query}`))).toBeUndefined();
  });

  it('accepts the provider result and ignores Google metadata and untrusted return URLs', () => {
    const state = 'x'.repeat(43);
    const accepted = googleReply(
      new URLSearchParams({
        state,
        code: 'synthetic-code',
        scope: 'openid email',
        prompt: 'consent',
        returnTo: 'https://outside.example.test',
      }),
    );

    expect(accepted).toEqual({ state, code: 'synthetic-code' });
    expect(googleReply(new URLSearchParams({ state, error: 'access_denied' }))).toEqual({
      state,
      result: 'cancelled',
    });
    expect(googleReply(new URLSearchParams({ state, error: 'synthetic-provider-error' }))).toEqual({
      state,
      result: 'failed',
    });
    expect(googleReply(new URLSearchParams({ code: 'synthetic-code' }))).toBeUndefined();
  });

  it.each([
    { scenario: 'a 512-character ordinary path', body: { returnTo: '/'.padEnd(512, 'x') }, accepted: true },
    { scenario: 'a 513-character ordinary path', body: { returnTo: '/'.padEnd(513, 'x') }, accepted: false },
    {
      scenario: 'an 8192-character native path',
      body: { returnTo: '/native/sign-in?request='.padEnd(8192, 'x') },
      accepted: true,
    },
    {
      scenario: 'an 8193-character native path',
      body: { returnTo: '/native/sign-in?request='.padEnd(8193, 'x') },
      accepted: false,
    },
    { scenario: 'null returnTo', body: { returnTo: null }, accepted: true },
    { scenario: 'omitted returnTo', body: {}, accepted: true },
  ])('parses a Google start request with $scenario (accepted: $accepted)', ({ body, accepted }) => {
    expect(googleContracts.startGoogle.request.safeParse({ body }).success).toBe(accepted);
  });

  it.each([
    '//outside.example.test',
    '/%2Foutside.example.test',
    '/\\outside.example.test',
    'https://outside.example.test',
  ])('rejects external return path %s', (path) => {
    expect(googleDestination('es', path)).toEqual({ locale: 'es', returnTo: null });
  });

  it('returns errors to the originating sign-up page for a sign-up flow', () => {
    const destination = googleDestination('es', '/account', true);

    expect(googleRetry('login', destination)).toBe('/sign-up');
    expect(googleRetry('link', destination)).toBe('/google/manage');
    expect(googleRetry('reauth', destination)).toBe('/reauthenticate');
  });
});
