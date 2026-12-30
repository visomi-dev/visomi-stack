import { createHash, randomBytes } from 'node:crypto';

import { DATABASE, DATABASE_POOL, type Database } from '@visomi-stack/backend-db';
import { inject } from '@visomi-stack/backend-shared';
import { AuthHttpError, HttpError, routes } from '@visomi-stack/web-backend-shared';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';

import { serializeSessionUser, SessionResponses } from '../sessions/response';
import type { Authorization } from '../shared/authorization';
import { AUTH_CONFIG, type AuthConfig } from '../shared/config';
import { sessionView } from '../shared/http';
import { readPrincipal, requireFull } from '../shared/identity';
import { requireFresh } from '../shared/security';

import { nativeAppFor } from './config';
import { nativeContracts, type NativeAuthorization, type NativeExchange } from './contract';

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const codeKey = (app: string, redirect: string, challenge: string, code: string) =>
  `native-sign-in:${hash(JSON.stringify([app, redirect, challenge, code]))}`;

export class NativeSignInController {
  private readonly pool = inject<Pool>(DATABASE_POOL);
  private readonly database = inject<Database>(DATABASE);
  private readonly config = inject<AuthConfig>(AUTH_CONFIG);
  private readonly responses = inject(SessionResponses);

  validate(_request: Request, response: Response, { body }: { body: NativeAuthorization }): void {
    const app = nativeAppFor(this.config.nativeApps, body.app, body.redirect);

    if (!app) {
      throw new HttpError(400, 'native_request_invalid');
    }

    response.json({ name: app.name });
  }

  async authorize(request: Request, response: Response, { body }: { body: NativeAuthorization }): Promise<void> {
    const { app, redirect, challenge, state } = body;

    if (!nativeAppFor(this.config.nativeApps, app, redirect)) {
      throw new HttpError(400, 'native_request_invalid');
    }

    const user = requireFull(request.user);

    requireFresh(user, this.config);

    const code = randomBytes(32).toString('base64url');

    // Store the proof at confirmation time, even if the source session is updated in place.
    await this.pool.query(
      `WITH expired AS (
         DELETE FROM auth_sessions WHERE expire <= now() AND sid LIKE 'native-sign-in:%'
       )
       INSERT INTO auth_sessions (sid, sess, expire)
       VALUES ($1, $2::jsonb, now() + interval '60 seconds')`,
      [
        codeKey(app, redirect, challenge, code),
        JSON.stringify({ source: request.sessionID, principal: serializeSessionUser(user) }),
      ],
    );

    const url = new URL(redirect);

    url.searchParams.set('code', code);
    url.searchParams.set('state', state);

    response.json({ url: url.href });
  }

  async exchange(request: Request, response: Response, { body }: { body: NativeExchange }): Promise<void> {
    const { app, redirect, code, verifier } = body;

    if (request.user || !nativeAppFor(this.config.nativeApps, app, redirect)) {
      throw new AuthHttpError(401, 'native_exchange_invalid');
    }

    const result = await this.pool.query<{ principal: unknown }>(
      `WITH consumed AS (
         DELETE FROM auth_sessions WHERE sid = $1 AND expire > now()
         RETURNING sess
       )
       SELECT consumed.sess->'principal' AS principal
       FROM consumed
       JOIN auth_sessions AS source ON source.sid = consumed.sess->>'source'
       WHERE source.revoked_at IS NULL AND source.expire > now()`,
      [codeKey(app, redirect, hash(verifier), code)],
    );
    const user = await readPrincipal(this.database, result.rows[0]?.principal);

    if (!user || user.level !== 'full') {
      throw new AuthHttpError(401, 'native_exchange_invalid');
    }

    await this.responses.establish(request, user);

    response.json(sessionView(request));
  }
}

export function createNativeRouter(
  controller: NativeSignInController,
  authenticated: Authorization['authenticated'],
): Router {
  const router = Router();

  routes.register(
    router,
    [
      { contract: nativeContracts.validate, handler: controller.validate },
      { contract: nativeContracts.authorize, handler: controller.authorize, beforeValidation: [authenticated()] },
      { contract: nativeContracts.exchange, handler: controller.exchange },
    ],
    controller,
  );

  return router;
}
