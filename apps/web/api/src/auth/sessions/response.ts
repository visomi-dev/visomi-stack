import { randomBytes } from 'node:crypto';

import { inject, REALTIME_PUBLISHER, type RealtimePublisher } from '@visomi-stack/backend-shared';
import { AuthHttpError, HttpError } from '@visomi-stack/web-backend-shared';
import type { Request, Response } from 'express';

import { Recovery } from '../recovery/service';
import { AUTH_CONFIG, clearSessionCookie, type AuthConfig } from '../shared/config';
import { destroySession, saveSession, sessionView } from '../shared/http';
import { requireFull, type Principal } from '../shared/identity';

import { sessionPlatform } from './platform';

export class SessionResponses {
  private readonly config = inject<AuthConfig>(AUTH_CONFIG);
  private readonly realtime = inject<RealtimePublisher>(REALTIME_PUBLISHER, { optional: true });
  private readonly recovery = inject(Recovery);

  async establish(request: Request, user: Principal): Promise<void> {
    const previous = request.sessionID;

    await new Promise<void>((resolve, reject) =>
      request.logIn(user, (error) => (error ? reject(new HttpError(503, 'session_unavailable')) : resolve())),
    );

    request.session.csrf = randomBytes(32).toString('base64url');
    request.session.platform = sessionPlatform(request.get('x-client-platform'));

    await saveSession(request);

    if (user.grantId) {
      await this.recovery.bindGrant(previous, request.sessionID, user);
    }
  }

  async send(
    request: Request,
    response: Response,
    user: Principal | null,
    extras: Record<string, unknown> = {},
  ): Promise<void> {
    if (user) {
      if (this.config.destinations && response.locals?.['requestOrigin'] === this.config.destinations.app) {
        // Account changes keep the same authenticated identity across the three host cookies.
        if (requireFull(request.user).id !== user.id || user.level !== 'full') {
          throw new AuthHttpError(403, 'identity_mismatch');
        }

        request.user = user;
        request.session.passport = { user: serializeSessionUser(user) };

        await saveSession(request);
      } else {
        await this.establish(request, user);
      }

      response.json({ ...sessionView(request), ...extras });
    } else {
      const sid = request.sessionID;

      await destroySession(request);

      void this.realtime?.notifySession(sid).catch(() => undefined);
      clearSessionCookie(this.config, response);
      response.status(204).end();
    }
  }
}

export function serializeSessionUser(user: Express.User) {
  return {
    id: user.id,
    method: user.method,
    methodId: user.methodId,
    credentialId: user.credentialId,
    authenticatedAt: user.authenticatedAt,
    version: user.version,
    level: user.level,
    secondFactor: user.secondFactor,
    grantId: user.grantId,
  };
}
