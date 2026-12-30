import { HttpError, routes } from '@visomi-stack/web-backend-shared';
import { Router, json, type Request, type RequestHandler } from 'express';

import { authErrorHandler } from '../auth/shared/http';
import type { AuthRuntime } from '../auth/runtime';
import { requireFull } from '../auth/shared/identity';
import { digest } from '../auth/shared/secrets';
import { csrf, rateLimit } from '../auth/shared/security';

import { pushContracts } from './contract';
import type { PushNotifications } from './service';

function actor(request: Request) {
  return requireFull(request.user);
}

export function createPushRouter(auth: AuthRuntime, push: PushNotifications): Router {
  const router = Router();
  const origin = auth.config.destinations?.vault ?? auth.config.origin;
  const browser: RequestHandler = (request, response, next) => {
    response.set('Cache-Control', 'private, no-store').vary('Cookie');
    actor(request);

    const host = new URL(origin).host;
    const site = request.get('sec-fetch-site');

    const suppliedOrigin = request.get('origin');

    if (
      request.get('host') !== host ||
      (suppliedOrigin !== undefined && suppliedOrigin !== origin) ||
      site === 'cross-site' ||
      site === 'same-site'
    ) {
      throw new HttpError(403, 'permission_denied');
    }

    next();
  };
  const configured: RequestHandler = (_request, _response, next) => {
    push.requireConfigured();
    next();
  };
  const testBudget: RequestHandler = async (request, response, next) => {
    const subject = digest(auth.config.secret, 'push-test', actor(request).id);
    const { totalHits } = await auth.requestLimits.increment(`push-test:${subject}`);

    if (totalHits > 2) {
      response.set('Retry-After', '60');

      throw new HttpError(429, 'rate_limited');
    }

    next();
  };
  const guards = [auth.requireInitialized, browser, rateLimit(auth.requestLimits, auth.config, 'web-push')];
  const mutation = [...guards, csrf({ ...auth.config, origin }), configured];
  const readJson = json({ limit: '4kb' });

  routes.register(router, [
    {
      contract: pushContracts.status,
      beforeValidation: guards,
      handler: async (request, response) => {
        const status = await push.status(request.sessionID, actor(request).id);

        return response.json(status);
      },
    },
    {
      contract: pushContracts.register,
      beforeValidation: [...mutation, readJson],
      handler: async (request, response, { body }) => {
        await push.register(request.sessionID, actor(request), body);

        return response.status(204).end();
      },
    },
    {
      contract: pushContracts.remove,
      beforeValidation: mutation,
      handler: async (request, response) => {
        await push.remove(request.sessionID, actor(request).id);

        return response.status(204).end();
      },
    },
    {
      contract: pushContracts.test,
      beforeValidation: [...mutation, testBudget, readJson],
      handler: async (request, response) => {
        await push.test(request.sessionID, actor(request).id, 'test');

        return response.status(204).end();
      },
    },
  ]);

  router.use(authErrorHandler);

  return router;
}
