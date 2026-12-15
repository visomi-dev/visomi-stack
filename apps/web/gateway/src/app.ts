import type { BackupObjects, Database } from '@visomi-stack/backend-db';
import {
  type VisitAnalytics,
  HttpError,
  type createBrowserTelemetry,
  httpObservability,
  securityHeaders,
  setHttpOperation,
  type HttpOperation,
  type Observability,
} from '@visomi-stack/web-backend-shared';
import express, { Router, static as serveStatic, type RequestHandler, type Express } from 'express';

import type { ApiModule, EmbeddedAuthentication } from './api-module';
import type { SiteModule } from './site-module';
import type { ApplicationModule } from './application-module';
import { pageErrors } from './page-errors';

type GatewayOptions = {
  api: ApiModule;
  visits?: VisitAnalytics;
  exampleHarness?: boolean;
  backupObjects?: BackupObjects;
  site?: SiteModule;
  database?: Database;
  application?: ApplicationModule;
  auth?: EmbeddedAuthentication;
  observability?: Observability;
  browserTelemetry?: Pick<ReturnType<typeof createBrowserTelemetry>, 'context' | 'router'>;
  trustProxy?: string[] | 1;
  helmetMode?: 'managed' | 'inherited';
  errorMode?: 'managed' | 'inherited';
  staticDirectory?: string;
};

export function createGatewayApp(options: GatewayOptions) {
  const examples = options.api.exampleApiVersion === 1;
  const app = express();
  const errors = pageErrors(options.site?.clientDirectory);

  app.disable('x-powered-by');

  registerSecurity(app, options);

  // This namespace never falls through to authentication or website rendering.
  const publicFiles = Router();

  publicFiles.use(markOperation('site.asset'));

  publicFiles.use((request, response, next) => {
    try {
      decodeURIComponent(request.path);
    } catch {
      response.status(400).set('cache-control', 'no-store').json({ error: 'request_invalid' });

      return;
    }

    next();
  });

  if (options.staticDirectory) {
    publicFiles.use(
      serveStatic(options.staticDirectory, {
        index: false,
        redirect: false,
        dotfiles: 'ignore',
        maxAge: '1y',
        immutable: true,
        setHeaders: (response) => response.setHeader('cross-origin-resource-policy', 'cross-origin'),
      }),
    );
  }

  publicFiles.use((_request, response) =>
    response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' }),
  );
  app.use('/static', publicFiles);

  app.use((request, response, next) => {
    let path: string;

    try {
      path = decodeURIComponent(request.path).toLowerCase();
    } catch {
      return errors(new HttpError(400, 'request_invalid'), request, response, next);
    }

    if (path.endsWith('.map')) {
      response.status(404).json({ error: 'not_found' });

      return;
    }

    if (/\/system-errors(?:\/|$)/.test(path)) {
      return errors(new HttpError(404, 'not_found'), request, response, next);
    }

    next();
  });

  registerTelemetry(app, options);

  if (options.auth) {
    // Public assets and error documents remain available during an authentication outage.
    const authentication = Router();

    const matchAuthenticationPath: RequestHandler = (request, _response, next) => {
      if (/^\/app(?:\/|$)/i.test(request.path)) {
        next();
      } else {
        next('router');
      }
    };

    authentication.use(matchAuthenticationPath, options.auth.middleware);
    app.use(authentication);
  }

  app.use(
    '/api',
    options.api.createApp({
      basePath: '/api',
      authMode: 'managed',
      errorMode: 'inherited',
      helmetMode: 'inherited',
      auth: options.auth,
      observability: options.observability,
      ...(examples && options.exampleHarness ? { exampleHarness: true } : {}),
      ...(examples && options.backupObjects ? { backupObjects: options.backupObjects } : {}),
    }),
  );

  if (options.application) {
    const application = options.application.createApp({
      observability: options.observability,
      errorMode: 'inherited',
      helmetMode: 'inherited',
      ...(options.trustProxy ? { trustProxy: options.trustProxy } : {}),
      authContext: (request) => ({
        available: Boolean(options.auth?.snapshot),
        session: options.auth?.snapshot?.(request) ?? null,
      }),
    });

    // Preserve /app in the URL for Angular's localized assets and SSR manifest.
    app.use((request, response, next) => {
      if (request.path === '/app' || request.path.startsWith('/app/')) {
        application(request, response, next);
      } else {
        next();
      }
    });
  }

  // Public pages must never turn missing API or future application routes into site responses.
  app.use((request, response, next) => {
    if (/^\/(?:api|app)(?:\/|$)/i.test(request.path)) {
      return errors(new HttpError(404, 'not_found'), request, response, next);
    }

    next();
  });

  const site = options.site;

  if (site) {
    app.use(markOperation('site.asset'), serveStatic(site.clientDirectory, { index: false, redirect: false }));
    app.use(markOperation('site.page'));
    app.use(/^\/(?:en|es)\/blog(?:\/|$)/, markOperation('blog.index'));
    app.use(/^\/(?:en|es)\/blog\/[^/]+\/?$/, markOperation('blog.article'));
    app.use(/^\/(?:en|es)\/blog\/rss\.xml\/?$/, markOperation('blog.feed'));
    app.use((request, response, next) =>
      site.handler(request, response, next, {
        database: options.database,
        cspNonce: response.locals['cspNonce'],
      }),
    );
  }

  app.use((request, response, next) => errors(new HttpError(404, 'not_found'), request, response, next));

  if ((options.errorMode ?? 'managed') === 'managed') {
    app.use(errors);
  }

  return app;
}

function registerSecurity(app: Express, options: GatewayOptions): void {
  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  if (options.observability) {
    app.use(httpObservability(options.observability), markOperation('site.unmatched'));
    app.use('/app', markOperation('app.render'));
    app.use('/api', markOperation('api.unmatched'));
  }

  if ((options.helmetMode ?? 'managed') !== 'managed') {
    return;
  }

  const headers = securityHeaders();
  const blogArticleHeaders = securityHeaders({ nonce: true });
  const applicationHeaders = securityHeaders({
    nonce: true,
    wasm: true,
    google: options.auth?.googleEnabled === true,
  });

  app.use((request, response, next) => {
    if (request.path === '/app' || request.path.startsWith('/app/')) {
      return applicationHeaders(request, response, next);
    }

    if (/^\/(en|es)\/blog\/[a-z0-9-]+\/?$/.test(request.path)) {
      return blogArticleHeaders(request, response, next);
    }

    return headers(request, response, next);
  });
}

function markOperation(operation: HttpOperation): RequestHandler {
  return (_request, response, next) => {
    setHttpOperation(response, operation);
    next();
  };
}

function registerTelemetry(app: Express, options: GatewayOptions): void {
  app.use('/telemetry', markOperation('observability.browser.intake'));
  app.use('/telemetry/visits', markOperation('observability.visits'));

  if (options.visits) {
    app.use('/telemetry/visits', options.visits.router);
  }

  app.get('/telemetry/visits/config', (_request, response) =>
    response.set('cache-control', 'no-store').json({ enabled: false }),
  );

  if (options.browserTelemetry) {
    app.use(options.browserTelemetry.context);
    app.use('/telemetry', options.browserTelemetry.router);
  }

  // Disabled capture must not produce a failed resource request on every page.
  app.get('/telemetry/config', (_request, response) =>
    response.set('cache-control', 'no-store').json({ enabled: false }),
  );
}
