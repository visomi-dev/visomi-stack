import { createHash, createHmac, randomBytes } from 'node:crypto';

import type { Database } from '@visomi-stack/backend-db';
import { AuthHttpError } from '@visomi-stack/web-backend-shared';
import type { Request, Response } from 'express';
import type { Pool } from 'pg';

import { cookieScope, sessionCookieOptions, type AuthConfig } from '../shared/config';
import { readPrincipal, requireFull } from '../shared/identity';

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const handoffKey = (code: string, challenge: string, origin: string) =>
  `session-handoff:${hash(JSON.stringify([origin, challenge, code]))}`;

export function sessionHandoff(pool: Pool, database: Database, config: AuthConfig) {
  return {
    async issue(request: Request, challenge: string, origin: string, target: string): Promise<string> {
      requireFull(request.user);
      const code = randomBytes(32).toString('base64url');

      // The namespace cannot collide with session IDs. Expired handoffs are reaped on issuance.
      await pool.query(
        `WITH expired AS (
           DELETE FROM auth_sessions WHERE expire <= now() AND sid LIKE 'session-handoff:%'
         )
         INSERT INTO auth_sessions (sid, sess, expire)
         VALUES ($1, $2::jsonb, now() + interval '60 seconds')`,
        [handoffKey(code, challenge, origin), JSON.stringify({ source: request.sessionID, target })],
      );

      return code;
    },

    async exchange(
      request: Request,
      response: Response,
      code: string,
      verifier: string,
      origin: string,
    ): Promise<string> {
      const result = await pool.query<{ sid: string; principal: unknown; target: string }>(
        `WITH consumed AS (
           DELETE FROM auth_sessions WHERE sid = $1 AND expire > now()
           RETURNING sess
         )
         SELECT source.sid, source.sess->'passport'->'user' AS principal, consumed.sess->>'target' AS target
         FROM consumed
         JOIN auth_sessions AS source ON source.sid = consumed.sess->>'source'
         WHERE source.revoked_at IS NULL AND source.expire > now()`,
        [handoffKey(code, hash(verifier), origin)],
      );
      const record = result.rows[0];
      const principal = await readPrincipal(database, record?.principal);

      if (!record || !principal || principal.level !== 'full') {
        throw new AuthHttpError(401, 'authentication_required');
      }

      if (request.user && request.user.id !== principal.id) {
        throw new AuthHttpError(403, 'identity_mismatch');
      }

      const { name, secret } = cookieScope(config, origin);
      // Match express-session's signed cookie format using this destination's signing key.
      const signature = createHmac('sha256', secret).update(record.sid).digest('base64').replace(/=+$/, '');

      response.cookie(name, `s:${record.sid}.${signature}`, sessionCookieOptions(config, origin));

      return record.target;
    },
  };
}
