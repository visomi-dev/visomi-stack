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
import { rateLimit } from 'express-rate-limit';

import type { ApiModule, EmbeddedAuthentication } from './api-module';
import type { SiteModule } from './site-module';
import type { ApplicationModule } from './application-module';
import { movedDocument, retiredLocation } from './moved-documents';
import { nativeAssociationRoutes, nativeEntry } from './native-sign-in';
import { pageErrors } from './page-errors';
import { sessionContinuation } from './session-continuation';
import { privateApiRequest, servesApi } from './surface-api';
import {
  applicationDocument,
  continuationPath,
  privateDocument,
  currentPath,
  legacyDocument,
  continuationSurface,
  hasHost,
  legacyRedirect,
  localizedDocument,
  redirectQuery,
  singleLegacyVaultPath,
  rejectForeignOrigin,
  type Surface,
  type SplitOrigins,
  type WebOrigins,
} from './web-origins';

import { applicationMount, authPath, vaultPath } from '@visomi-stack/web-shared-observability';

type GatewayOptions = {
  api: ApiModule;
  visits?: VisitAnalytics;
  appVisits?: VisitAnalytics;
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
  const split = options.origins?.mode === 'split' ? options.origins : undefined;
  const errors = pageErrors(options.site?.clientDirectory, split?.auth ?? applicationMount);

  app.disable('x-powered-by');

  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  if (split) {
    registerSplitHosts(app, options, split);
  } else if (options.origins?.mode === 'single') {
    app.use(singleHosts(options.origins, options.auth));
  }

  registerSecurity(app, options, !split);

  if (split) {
    app.use(legacyRedirect(split, 'site'));
  }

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

  if (!split) {
    registerSingleApplication(app, options);
  }

  // Public pages must never turn missing API or future application routes into site responses.
  app.use((request, response, next) => {
    if (/^\/(?:api|app)(?:\/|$)/i.test(request.path)) {
      return errors(new HttpError(404, 'not_found'), request, response, next);
    }

    next();
  });

  registerSite(app, options, split);

  app.use((request, response, next) => errors(new HttpError(404, 'not_found'), request, response, next));

  if ((options.errorMode ?? 'managed') === 'managed') {
    app.use(errors);
  }

  return app;
}

function documentLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 60_000,
    limit: 300,
    legacyHeaders: false,
    standardHeaders: false,
    // Keep the library's default checks and proxy-aware IPv6 subnet keys.
    logger: { error: discardLimitDiagnostic, warn: discardLimitDiagnostic },
    handler: (_request, response, next) => {
      response.set('retry-after', '60').set('cache-control', 'no-store');
      next(new HttpError(429, 'rate_limited'));
    },
  });
}

function discardLimitDiagnostic(): void {
  // Raw library diagnostics can contain client addresses.
}

function registerSite(app: Express, options: GatewayOptions, origins: SplitOrigins | undefined): void {
  const site = options.site;

  if (!site) {
    return;
  }

  app.use(markOperation('site.asset'), serveStatic(site.clientDirectory, { index: false, redirect: false }));
  app.use(markOperation('site.page'));
  app.use(/^\/(?:en|es)\/blog(?:\/|$)/, markOperation('blog.index'));
  app.use(/^\/(?:en|es)\/blog\/[^/]+\/?$/, markOperation('blog.article'));
  app.use(/^\/(?:en|es)\/blog\/rss\.xml\/?$/, markOperation('blog.feed'));
  app.use((request, response, next) => {
    // Google has the URL without a trailing slash, and the site requires one.
    request.url = request.url.replace(/^(\/(?:en|es)\/privacy-policy)(?=\?|$)/, '$1/');

    return site.handler(request, response, next, {
      database: options.database,
      cspNonce: response.locals['cspNonce'],
      appOrigin: origins?.app ?? applicationMount,
      authOrigin: origins?.auth ?? applicationMount,
    });
  });
}

function singleHosts(origins: WebOrigins & { mode: 'single' }, auth?: EmbeddedAuthentication): RequestHandler {
  const documents = nativeAssociationRoutes('single', auth).use(rejectForeignOrigin(origins.site));

  return (request, response, next) => {
    const site = hasHost(request, origins.site);
    const retired = (['auth', 'app', 'vault'] as const).find((surface) => {
      const origin = origins.retired?.[surface];

      return origin && hasHost(request, origin);
    });

    if (
      ['GET', 'HEAD'].includes(request.method) &&
      request.path === '/healthz' &&
      (site || retired || hasHost(request, 'http://healthcheck.railway.app'))
    ) {
      return response.sendStatus(200);
    }

    if (site) {
      return documents(request, response, next);
    }

    const location = retired && retiredLocation(request, retired, origins.site);

    if (location) {
      return response.set('cache-control', 'no-store').redirect(302, location);
    }

    return response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' });
  };
}

function registerSingleApplication(app: Express, options: GatewayOptions): void {
  const router = Router();

  registerSurfaceApi(router, 'single', options);
  app.use(movedDocument);
  app.use(router);

  app.use(nativeEntry());

  if (options.application) {
    app.get(applicationMount, (request, response) =>
      response
        .set('cache-control', 'no-store')
        .redirect(302, `${applicationMount}/en/${redirectQuery(request.originalUrl)}`),
    );
    app.use(singleRedirect);
  }

  if (options.auth) {
    // Public assets and error documents remain available during an authentication outage.
    const authentication = Router();

    authentication.use((request, _response, next) => {
      const path = request.path.slice(applicationMount.length);

      next(
        (request.path === applicationMount || request.path.startsWith(`${applicationMount}/`)) &&
          (path === '/' || path === '' || applicationDocument(request, path))
          ? undefined
          : 'router',
      );
    });
    authentication.use(documentLimiter());
    for (const middleware of options.auth.middleware) {
      authentication.use(middleware);
    }

    app.use(authentication);
  }

  if (!options.application) {
    return;
  }

  app.use('/brand', serveStatic(`${options.application.clientDirectory}/en/brand`, { index: false, redirect: false }));
  const application = options.application.createApp({
    origins: options.origins,
    errorMode: 'inherited',
    helmetMode: 'inherited',
    trustProxy: options.trustProxy,
    authContext: (request) => ({
      available: Boolean(options.auth?.snapshot),
      session: options.auth?.snapshot?.(request) ?? null,
      googleEnabled: options.auth?.googleEnabled === true,
    }),
  });

  app.use((request, response, next) =>
    request.path.startsWith(`${applicationMount}/`) ? application(request, response, next) : next(),
  );
}

const singleRedirect: RequestHandler = (request, response, next) => {
  if (!request.path.startsWith(`${applicationMount}/`)) {
    return next();
  }

  const legacy = legacyDocument(request.path);

  if (legacy && localizedDocument(request, request.path.slice(applicationMount.length))) {
    const query = redirectQuery(request.originalUrl);
    const path = legacy.path;
    const target = singleLegacyVaultPath(path, new URLSearchParams(query))
      ? vaultPath(currentPath('vault', path), true)
      : authPath(path, true);

    if (target !== legacy.path) {
      return response
        .set('cache-control', 'no-store')
        .redirect(302, `${applicationMount}/${legacy.locale}${target}${query}`);
    }
  }

  return next();
};

function registerSplitHosts(app: Express, options: GatewayOptions, origins: SplitOrigins): void {
  const continuation = options.auth?.handoff && sessionContinuation(origins, options.auth, options.auth.handoff);
  const surfaceVisits = { app: options.appVisits, auth: undefined };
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

    router.use(nativeAssociationRoutes(surface, options.auth));

    router.use(rejectForeignOrigin(origins[surface]));
    router.use(legacyRedirect(origins, surface));
    continuation?.register(router, surface);

    if (surface !== 'vault') {
      registerTelemetry(router, {
        browserTelemetry: options.hostTelemetry?.[surface],
        visits: surfaceVisits[surface],
      });
    }

    registerSurfaceApi(router, surface, options);

    router.get(['/', '/app'], (_request, response) => response.set('cache-control', 'no-store').redirect(302, '/en/'));

    if (module) {
      const application = module.createApp({
        origins: { ...origins, mode: 'split' },
        observability,
        errorMode: 'inherited',
        helmetMode: 'inherited',
        trustProxy: options.trustProxy,
        authContext: (request) => ({
          available: Boolean(options.auth?.snapshot),
          session: options.auth?.snapshot?.(request) ?? null,
          googleEnabled: options.auth?.googleEnabled === true,
        }),
      });

      router.use((request, response, next) => {
        if (!localizedDocument(request)) {
          return next();
        }

        const path = request.path.slice(3);
        const language = request.path.startsWith('/es') ? '/es' : '/en';

        if (path === '' || (path === '/' && surface !== 'vault')) {
          const entry = { auth: '/sign-in', app: '/home', vault: '/' };
          const query = redirectQuery(request.originalUrl);

          return response.set('cache-control', 'no-store').redirect(302, `${language}${entry[surface]}${query}`);
        }

        return next();
      });

      if (options.auth) {
        const authentication = Router();

        authentication.use((request, _response, next) => {
          next(applicationDocument(request) ? undefined : 'router');
        });

        const middleware = options.auth.surfaces?.[surface] ?? options.auth.middleware;

        authentication.use(documentLimiter());
        authentication.use(...middleware, sessionDocuments(surface, options.auth, continuation, origins));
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
  origins: SplitOrigins,
): RequestHandler {
  return (request, response, next) => {
    const full = auth.snapshot?.(request)?.access === 'full';
    const path = request.path.slice(3);

    if (surface !== 'auth') {
      // Cloud invitations keep their fragment until the visitor chooses to sign in.
      const target = path === '/db-example/cloud/join' ? undefined : continuationPath(request.originalUrl);

      if (!full && continuation && target && continuationSurface(target) === surface) {
        return continuation.start(target, response);
      }
    } else if (full && continuation && anonymousDocument(path)) {
      return response.set('cache-control', 'no-store').redirect(302, continuation.destination(request));
    } else if (!full && /^\/(?:passkeys\/enroll|reauthenticate|google\/manage)$/.test(path)) {
      const language = request.path.slice(1, 3);
      const requested = request.query['returnTo'];
      const returnTo = typeof requested === 'string' ? requested : '/security';

      return response
        .set('cache-control', 'no-store')
        .redirect(302, `${origins.auth}/${language}/sign-in?${new URLSearchParams({ returnTo })}`);
    }

    return next();
  };
}

function anonymousDocument(path: string): boolean {
  return /^\/(?:sign-in|sign-up|forgot-password|reset-password|recovery|device-approval|verify-email)(?:\/|$)/.test(
    path,
  );
}

function registerSurfaceApi(router: Router, surface: Surface | 'single', options: GatewayOptions): void {
  const api = options.api.createApp({
    basePath: '/api',
    authMode: 'managed',
    errorMode: 'inherited',
    helmetMode: 'inherited',
    auth: options.auth,
    ...(surface === 'single' ? { observeRequest: (request) => !privateApiRequest(request) } : { surface }),
    observability: surface === 'vault' ? false : options.observability,
    ...(options.trustProxy ? { trustProxy: options.trustProxy } : {}),
    ...(options.api.exampleApiVersion === 1 && options.exampleHarness ? { exampleHarness: true } : {}),
    ...(options.api.exampleApiVersion === 1 && options.backupObjects ? { backupObjects: options.backupObjects } : {}),
  });

  router.use('/api', markOperation('api.unmatched'), (request, response, next) => {
    try {
      decodeURIComponent(request.path);
    } catch {
      return next(new HttpError(400, 'request_invalid'));
    }

    if (
      !(surface === 'single'
        ? singleApi(request.method, request.path)
        : servesApi(surface, request.method, request.path))
    ) {
      response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' });

      return;
    }

    return api(request, response, next);
  });
}

function singleApi(method: string, path: string): boolean {
  if (/^\/auth\/google\/(?:callback|pending)\/?$/.test(path)) {
    return method === 'GET';
  }

  if (path.replace(/\/$/, '') === '/auth/google/complete') {
    return false;
  }

  return (
    (['GET', 'HEAD'].includes(method) && /^\/(?:openapi\.json)?$/.test(path)) ||
    (['auth', 'app', 'vault'] as const).some((owner) => servesApi(owner, method, path))
  );
}

function registerSecurity(app: Express, options: GatewayOptions, single: boolean): void {
  if (options.observability) {
    const observe = httpObservability(options.observability);

    app.use((request, response, next) => {
      if (single && (privateDocument(request) || privateApiRequest(request, '/api'))) {
        return next();
      }

      return observe(request, response, next);
    }, markOperation('site.unmatched'));
    app.use('/app', markOperation('app.render'));
    app.use('/api', markOperation('api.unmatched'));
  }

  if ((options.helmetMode ?? 'managed') !== 'managed') {
    return;
  }

  const headers = securityHeaders({ singleOrigin: single });
  const blogArticleHeaders = securityHeaders({ nonce: true, singleOrigin: single });
  const applicationHeaders = securityHeaders({
    nonce: true,
    isolated: true,
    singleOrigin: single,
    wasm: single,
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
