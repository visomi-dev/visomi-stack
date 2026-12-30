import { Router } from 'express';

import type { EmbeddedAuthentication } from './api-module';
import { redirectQuery, type Surface } from './web-origins';

import { applicationMount } from '@visomi-stack/web-shared-observability';

export function nativeEntry(): Router {
  return Router().get(/^\/(en|es)\/native\/sign-in$/, (request, response) =>
    response
      .set('cache-control', 'no-store')
      .redirect(
        302,
        `${applicationMount}/${request.params[0]}/auth/native/sign-in${redirectQuery(request.originalUrl)}`,
      ),
  );
}

export function nativeAssociationRoutes(surface: Surface | 'single', auth?: EmbeddedAuthentication): Router {
  const router = Router();

  if (surface !== 'auth' && surface !== 'single') {
    return router;
  }

  const associations = auth?.nativeAssociations;
  const documents = {
    '/.well-known/assetlinks.json': associations?.android,
    '/.well-known/apple-app-site-association': associations?.apple,
  };

  for (const [path, document] of Object.entries(documents)) {
    router.get(path, (_request, response) => {
      if (document) {
        response.json(document);
      } else {
        response.status(404).json({ error: 'not_found' });
      }
    });
  }

  return router;
}
