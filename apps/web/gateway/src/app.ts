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
import { sessionContinuation } from './session-continuation';
import {
  continuationPath,
  documentOwner,
  hasHost,
  localizedDocument,
  rejectForeignOrigin,
  type Surface,
  type WebOrigins,
} from './web-origins';

type GatewayOptions = {
  api: ApiModule;
  visits?: VisitAnalytics;
  exampleHarness?: boolean;
  backupObjects?: BackupObjects;
  site?: SiteModule;
  database?: Database;
  application?: ApplicationModule;
  authApplication?: ApplicationModule;
  vaultApplication?: ApplicationModule;
  origins?: WebOrigins;
  hostTelemetry?: Partial<Record<Surface, GatewayOptions['browserTelemetry']>>;
  auth?: EmbeddedAuthentication;
  observability?: Observability;
  browserTelemetry?: Pick<ReturnType<typeof createBrowserTelemetry>, 'context' | 'router'>;
  trustProxy?: string[] | 1;
  helmetMode?: 'managed' | 'inherited';
  errorMode?: 'managed' | 'inherited';
  staticDirectory?: string;
};

export function createGatewayApp(options: GatewayOptions) {
  const app = express();
  const errors = pageErrors(options.site?.clientDirectory);

  app.disable('x-powered-by');

  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  if (options.origins) {
    registerSplitHosts(app, options, options.origins);
  }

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

  if (!options.origins) {
    registerLegacyApplication(app, options);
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
        appOrigin: options.origins?.app,
        authOrigin: options.origins?.auth,
      }),
    );
  }

  app.use((request, response, next) => errors(new HttpError(404, 'not_found'), request, response, next));

  if ((options.errorMode ?? 'managed') === 'managed') {
    app.use(errors);
  }

  return app;
}

function registerLegacyApplication(app: Express, options: GatewayOptions): void {
  const examples = options.api.exampleApiVersion === 1;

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

  if (!options.application) {
    return;
  }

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

function registerSplitHosts(app: Express, options: GatewayOptions, origins: WebOrigins): void {
  const continuation = options.auth && sessionContinuation(origins, options.auth);
  const routes = {
    auth: surfaceRouter('auth', options.authApplication),
    app: surfaceRouter('app', options.application),
    vault: surfaceRouter('vault', options.vaultApplication),
  };

  app.use((request, response, next) => {
    const surface = (['auth', 'app', 'vault'] as const).find((name) => hasHost(request, origins[name]));
    const site = hasHost(request, origins.site);

    if (
      request.method === 'GET' &&
      request.path === '/healthz' &&
      (site || surface || hasHost(request, 'http://healthcheck.railway.app'))
    ) {
      response.sendStatus(200);

      return;
    }

    if (surface) {
      return routes[surface](request, response, next);
    }

    if (site) {
      return rejectForeignOrigin(origins.site)(request, response, next);
    }

    response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' });
  });

  function surfaceRouter(surface: Surface, module?: ApplicationModule) {
    const router = Router();
    const observability = surface === 'vault' ? undefined : options.observability;

    if (observability) {
      router.use(httpObservability(observability), markOperation('app.render'));
    }

    if ((options.helmetMode ?? 'managed') === 'managed') {
      router.use(
        securityHeaders({
          nonce: true,
          isolated: true,
          production: process.env['NODE_ENV'] === 'production' && origins[surface].startsWith('https:'),
          google: surface === 'auth' && options.auth?.googleEnabled === true,
          wasm: surface === 'vault',
        }),
      );
    }

    router.use(rejectForeignOrigin(origins[surface]));
    continuation?.register(router, surface);

    if (surface !== 'vault') {
      registerTelemetry(router, { browserTelemetry: options.hostTelemetry?.[surface] });
    }

    registerSurfaceApi(router, surface, options);

    router.get(['/', '/app', '/app/'], (_request, response) => response.redirect(302, '/app/en/'));

    if (module) {
      const application = module.createApp({
        origins,
        observability,
        errorMode: 'inherited',
        helmetMode: 'inherited',
        trustProxy: options.trustProxy,
        authContext: (request) => ({
          available: Boolean(options.auth?.snapshot),
          session: options.auth?.snapshot?.(request) ?? null,
        }),
      });

      router.use((request, response, next) => {
        if (!localizedDocument(request)) {
          return next();
        }

        const path = request.path.slice(7) || '/';
        const language = request.path.slice(5, 7);
        const authPage = surface === 'auth' && (path === '/' || path === '/auth');
        const home = surface === 'vault' ? '/db-example/vault' : '/home';

        if (authPage || path === '/') {
          return response.redirect(302, `/app/${language}${authPage ? '/auth/sign-in' : home}`);
        }

        if (path === '/security/google') {
          return response.redirect(302, `${origins.auth}/app/${language}/auth/google/manage`);
        }

        const owner = documentOwner(path, request.query);

        if (surface !== owner) {
          return response.set('cache-control', 'no-store').redirect(302, origins[owner] + request.originalUrl);
        }

        return next();
      });

      if (options.auth) {
        const authentication = Router();

        authentication.use((request, _response, next) => {
          next(localizedDocument(request) ? undefined : 'router');
        });

        if (options.auth.middleware.length) {
          authentication.use(...options.auth.middleware);
        }

        authentication.use(sessionDocuments(surface, options.auth, continuation, origins));
        router.use(authentication);
      }

      router.use(application);
    }

    router.use((_request, response) =>
      response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' }),
    );

    return router;
  }
}

function sessionDocuments(
  surface: Surface,
  auth: EmbeddedAuthentication,
  continuation: ReturnType<typeof sessionContinuation> | undefined,
  origins: WebOrigins,
): RequestHandler {
  return (request, response, next) => {
    const full = auth.snapshot?.(request)?.access === 'full';
    const path = request.path.slice(7);

    if (surface !== 'auth') {
      if (!full && continuation && protectedDocument(surface, path, request.originalUrl)) {
        return continuation.start(surface, request, response);
      }
    } else if (full && continuation && anonymousDocument(path)) {
      return response.set('cache-control', 'no-store').redirect(302, continuation.destination(request));
    } else if (!full && /^\/auth\/(?:passkeys\/enroll|reauthenticate|google\/manage)$/.test(path)) {
      const language = request.path.slice(5, 7);
      const requested = request.query['returnTo'];
      const returnTo = typeof requested === 'string' ? requested : '/security';

      return response
        .set('cache-control', 'no-store')
        .redirect(302, `${origins.auth}/app/${language}/auth/sign-in?${new URLSearchParams({ returnTo })}`);
    }

    return next();
  };
}

function protectedDocument(surface: Surface, path: string, url: string): boolean {
  // The join page retains its invitation fragment on the app origin before sign-in.
  return (
    path !== '/db-example/cloud/join' && Boolean(continuationPath(url) ?? (surface === 'vault' && path === '/security'))
  );
}

function anonymousDocument(path: string): boolean {
  return /^\/auth\/(?:sign-in|sign-up|forgot-password|reset-password|recovery|device-approval|verify-email)(?:\/|$)/.test(
    path,
  );
}

function registerSurfaceApi(router: Router, surface: Surface, options: GatewayOptions): void {
  const api = options.api.createApp({
    basePath: '/api',
    authMode: 'managed',
    errorMode: 'inherited',
    helmetMode: 'inherited',
    auth: options.auth,
    observability: surface === 'vault' ? false : options.observability,
    trustProxy: options.trustProxy,
    ...(options.api.exampleApiVersion === 1 && options.exampleHarness ? { exampleHarness: true } : {}),
    ...(options.api.exampleApiVersion === 1 && options.backupObjects ? { backupObjects: options.backupObjects } : {}),
  });

  router.use('/api', markOperation('api.unmatched'), (request, response, next) => {
    if (!servesApi(surface, request.path)) {
      response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' });

      return;
    }

    return api(request, response, next);
  });
}

// The phase-one session still uses the embedded auth router. API permissions move to their owning
// surfaces with the per-host session implementation. Keep persistence and ceremonies on their origins.
function servesApi(surface: Surface, path: string): boolean {
  if (/^\/example\/vault(?:\/|$)/i.test(path)) {
    return surface === 'vault';
  }

  if (/^\/(?:example\/cloud|admin)(?:\/|$)/i.test(path)) {
    return surface === 'app';
  }

  if (/^\/auth\/(?:passkeys\/(?:registration|authentication)|google|reauth)(?:\/|$)/i.test(path)) {
    return surface === 'auth';
  }

  return true;
}

function registerSecurity(app: Express, options: GatewayOptions): void {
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
    isolated: true,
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

function registerTelemetry(
  app: Pick<Router, 'use' | 'get'>,
  options: Pick<GatewayOptions, 'visits' | 'browserTelemetry'>,
): void {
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
