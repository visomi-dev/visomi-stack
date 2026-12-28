import {
  currentObservability,
  HttpError,
  httpErrorHandler,
  httpObservability,
  httpOperationFor,
  setHttpOperation,
  type RouteContract,
  routes,
  securityHeaders,
  type Observability,
} from '@visomi-stack/web-backend-shared';
import express, { Router, type RequestHandler } from 'express';
import type { BackupObjects } from '@visomi-stack/backend-db';

import { authErrorHandler, createAuthRouter } from './auth/router';
import type { AuthRuntime } from './auth/runtime';
import { apiOperationContracts, createOpenApiDocument, documentationContract, homeContract } from './openapi';
import { createExampleRouter, examplePath } from './example/router';
import { createObservabilityRouter, observabilityPath, privateObservability } from './observability/router';

export { createAuthentication } from './auth/runtime';
export { anonymous } from './auth/shared/authorization';
export type { AuthorizationContext, AuthorizationPolicy, AuthorizationRequirement } from './auth/shared/authorization';
export { authConfig } from './auth/shared/config';
export { createBackupObjects } from './db/s3-backup';
export const exampleApiVersion = 1;

export type AppOptions = {
  observability?: Observability | false;
  observeRequest?: (request: Parameters<RequestHandler>[0]) => boolean;
  auth?: AuthRuntime;
  surface?: 'auth' | 'app' | 'vault';
  authMode?: 'managed' | 'inherited';
  errorMode?: 'managed' | 'inherited';
  helmetMode?: 'managed' | 'inherited';
  trustProxy?: string[] | 1;
  basePath?: string;
  exampleHarness?: boolean;
  backupObjects?: BackupObjects;
};

export function createApp(options: AppOptions = {}) {
  const app = express();
  const examples = options.auth
    ? createExampleRouter(options.auth, options.exampleHarness, options.backupObjects)
    : undefined;
  const document = createOpenApiDocument(options.basePath, examples?.contracts);

  app.disable('x-powered-by');

  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  observeApi(app, options, examples?.contracts);

  if ((options.helmetMode ?? 'managed') === 'managed') {
    app.use(securityHeaders());
  }

  registerAuthentication(app, options);

  if (examples) {
    app.use(examplePath, examples.router);
  }

  routes.register(app, [
    { contract: documentationContract, handler: (_request, response) => response.json(document) },
    { contract: homeContract, handler: (_request, response) => response.json({ message: 'Hello API' }) },
  ]);
  app.use((_request, response) => {
    response.status(404).json({ error: 'not_found' });
  });

  if ((options.errorMode ?? 'managed') === 'managed') {
    app.use(httpErrorHandler);
  }

  return app;
}

function registerAuthentication(app: ReturnType<typeof express>, options: AppOptions): void {
  if (options.auth?.config.singleOrigin) {
    app.use(/^\/auth\/google\/callback\/?$/i, (_request, response, next) => {
      response.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
      next();
    });
  }

  app.use(observabilityPath, privateObservability);

  if (options.auth) {
    if ((options.authMode ?? 'managed') === 'managed') {
      const middleware = options.surface ? options.auth.surfaces?.[options.surface] : options.auth.middleware;

      app.use(middleware ?? unavailableAuthentication);
    }

    app.use('/auth', createAuthRouter(options.auth), authErrorHandler);
    app.use(observabilityPath, createObservabilityRouter(options.auth, process.env));
  } else {
    app.use('/auth', unavailableAuthentication);
  }
}

const unavailableAuthentication: RequestHandler = (_request, _response, next) =>
  next(new HttpError(503, 'authentication_unavailable'));

function observeApi(
  app: ReturnType<typeof express>,
  { observability: configured, observeRequest, auth }: AppOptions,
  contracts?: readonly RouteContract[],
) {
  const observability = configured === false ? undefined : (configured ?? currentObservability());

  if (!observability) {
    return;
  }

  const instrumentation = Router();
  const observe = httpObservability(observability);

  instrumentation.use((request, _response, next) => {
    const callback = auth?.config.singleOrigin && /^\/auth\/google\/callback\/?$/i.test(request.path);

    next(callback || observeRequest?.(request) === false ? 'router' : undefined);
  });
  instrumentation.use(observe, operationRoutes(contracts));
  app.use(instrumentation);
}

// Match the same static templates before auth, CSRF, and body validation can reject the request.
function operationRoutes(examples: readonly RouteContract[] = []) {
  const router = Router();

  router.use((_request, response, next) => {
    setHttpOperation(response, 'api.unmatched');
    next();
  });

  const contracts = apiOperationContracts(examples);

  for (const { method, path, operationId } of contracts) {
    const operation = httpOperationFor(operationId);

    if (operation) {
      router.all(path, (request, response, next) => {
        const expected = method.toUpperCase();
        const actual = method === 'get' && request.method === 'HEAD' ? 'GET' : request.method;

        if (actual !== expected) {
          next('route');

          return;
        }

        setHttpOperation(response, operation);
        next('router');
      });
    }
  }

  return router;
}
