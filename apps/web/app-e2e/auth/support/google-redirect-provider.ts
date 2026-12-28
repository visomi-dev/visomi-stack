import { createHash } from 'node:crypto';

import { LoginTicket, OAuth2Client, type GetTokenOptions, type VerifyIdTokenOptions } from 'google-auth-library';

type Proof = { nonce: string; email: string; subject: string; challenge: string };

const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Proof;

if (process.env['NODE_ENV'] !== 'test' || process.env['GOOGLE_AUTH_CLIENT_ID'] !== 'synthetic-client') {
  throw new Error('isolated_google_fixture_required');
}

// Replace only the network-facing Google methods. The gateway still builds the authorization
// URL and the API consumes the real session-bound state and verifies the returned claims.
Object.defineProperties(OAuth2Client.prototype, {
  getToken: {
    value: async (options: GetTokenOptions) => {
      const proof = decode(options.code);

      if (
        process.env['GOOGLE_AUTH_CLIENT_SECRET'] !== 'synthetic-secret' ||
        !options.codeVerifier ||
        createHash('sha256').update(options.codeVerifier).digest('base64url') !== proof.challenge
      ) {
        throw new Error('synthetic_google_exchange_rejected');
      }

      return { tokens: { id_token: options.code } };
    },
  },
  verifyIdToken: {
    value: async ({ idToken, audience }: VerifyIdTokenOptions) => {
      const proof = decode(idToken);
      const now = Math.floor(Date.now() / 1000);

      if (audience !== 'synthetic-client' || !/^[a-f0-9-]+@gmail\.com$/.test(proof.email)) {
        throw new Error('synthetic_google_token_rejected');
      }

      return new LoginTicket(undefined, {
        aud: audience,
        iss: 'https://accounts.google.com',
        nonce: proof.nonce,
        sub: proof.subject,
        email: proof.email,
        email_verified: true,
        iat: now,
        exp: now + 300,
      });
    },
  },
});
