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
import express, { Router } from 'express';
import type { BackupObjects } from '@visomi-stack/backend-db';

import { authErrorHandler, createAuthRouter } from './auth/router';
import type { AuthRuntime } from './auth/runtime';
import { exampleVaultDeleteContract } from './db/contracts';
import { authContracts, createOpenApiDocument, documentationContract, homeContract } from './openapi';
import { createExampleRouter, examplePath } from './example/router';
import {
  createObservabilityRouter,
  observabilityContracts,
  observabilityPath,
  privateObservability,
} from './observability/router';

export { createAuthentication } from './auth/runtime';
export { anonymous } from './auth/shared/authorization';
export type { AuthorizationContext, AuthorizationPolicy, AuthorizationRequirement } from './auth/shared/authorization';
export { authConfig } from './auth/shared/config';
export { createBackupObjects } from './db/s3-backup';
export const exampleApiVersion = 1;

export type AppOptions = {
  observability?: Observability;
  auth?: AuthRuntime;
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
  const observability = options.observability ?? currentObservability();

  app.disable('x-powered-by');

  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  observeApi(app, observability, examples?.contracts);

  if ((options.helmetMode ?? 'managed') === 'managed') {
    app.use(securityHeaders());
  }

  app.use(observabilityPath, privateObservability);

  if (options.auth) {
    if ((options.authMode ?? 'managed') === 'managed') {
      app.use(options.auth.middleware);
    }

    app.use('/auth', createAuthRouter(options.auth), authErrorHandler);
    app.use(observabilityPath, createObservabilityRouter(options.auth, process.env));
  } else {
    app.use('/auth', (_request, _response, next) => next(new HttpError(503, 'authentication_unavailable')));
  }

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

function observeApi(
  app: ReturnType<typeof express>,
  observability?: Observability,
  contracts?: readonly RouteContract[],
) {
  if (observability) {
    app.use(httpObservability(observability), operationRoutes(contracts));
  }
}

// Match the same static templates before auth, CSRF, and body validation can reject the request.
function operationRoutes(examples: readonly RouteContract[] = []) {
  const router = Router();
  const vaultPrefix = `${examplePath}/vault`;
  const vault = examples.filter(({ path }) => path.startsWith(`${vaultPrefix}/`));

  if (vault.length) {
    vault.push({ ...exampleVaultDeleteContract, path: vaultPrefix + exampleVaultDeleteContract.path });
  }

  const contracts = [...authContracts, ...vault, ...observabilityContracts];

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
