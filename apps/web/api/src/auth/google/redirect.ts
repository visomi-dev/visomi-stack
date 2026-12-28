import { createHash, randomBytes } from 'node:crypto';

import { CodeChallengeMethod, type OAuth2Client } from 'google-auth-library';

import { digest } from '../shared/secrets';

import { applicationMount, authPath, safeReturnTo } from '@visomi-stack/web-shared-observability';

export const googleCallbackPath = '/api/auth/google/callback';
export type GoogleIntent = 'login' | 'link' | 'reauth';
export type GoogleDestination = { locale: 'en' | 'es'; returnTo: string | null; signUp?: true };
export type GoogleReply = { state: string } & ({ code: string } | { result: 'cancelled' | 'failed' });

export const googleFallback: GoogleDestination = { locale: 'en', returnTo: null };

export function googleReply(query: URLSearchParams): GoogleReply | undefined {
  const states = query.getAll('state');
  const codes = query.getAll('code');
  const errors = query.getAll('error');

  if (states.length !== 1 || !/^[\w-]{43}$/.test(states[0])) {
    return undefined;
  }

  const state = states[0];

  if (!errors.length && codes.length === 1 && /^[\x21-\x7e]{1,4096}$/.test(codes[0])) {
    return { state, code: codes[0] };
  }

  if (!codes.length && errors.length === 1 && errors[0]) {
    return { state, result: errors[0] === 'access_denied' ? 'cancelled' : 'failed' };
  }

  return undefined;
}

export function googleDestination(locale: 'en' | 'es', returnTo: string | null, signUp?: true): GoogleDestination {
  return {
    locale,
    returnTo: safeReturnTo(returnTo, `${applicationMount}/${locale}/`, true),
    ...(signUp && { signUp }),
  };
}

export function googlePage(destination: GoogleDestination, path: string): string {
  return `${applicationMount}/${destination.locale}${authPath(path, true)}`;
}

export function googleRetry(intent: GoogleIntent, destination: GoogleDestination): string {
  switch (intent) {
    case 'link':
      return '/google/manage';
    case 'reauth':
      return '/reauthenticate';
    default:
      return destination.signUp ? '/sign-up' : '/sign-in';
  }
}

export function googleStateHash(secret: string, sid: string, state: string): string {
  return digest(secret, `google-state:${sid}`, state);
}

// The verifier is recoverable only with the server key, original session and flow state.
export function googleVerifier(secret: string, sid: string, state: string): string {
  return digest(secret, `google-verifier:${sid}`, state);
}

export function authorizationRequest(client: OAuth2Client, secret: string, sid: string) {
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = googleVerifier(secret, sid, state);
  const url = new URL(
    client.generateAuthUrl({
      response_type: 'code',
      scope: ['openid', 'email'],
      prompt: 'select_account',
      state,
      code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }),
  );

  url.searchParams.set('nonce', nonce);

  return { authorizationUrl: url.href, nonce, stateHash: googleStateHash(secret, sid, state) };
}
