import { createHmac, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

import { AngularNodeAppEngine, writeResponseToNodeResponse } from '@angular/ssr/node';
import express, { Router, static as serveStatic } from 'express';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import type { AuthRenderContext } from './app/auth/session/models';
import { createSsrProxyPolicy } from './ssr-proxy-policy';
import { createSsrRequest } from './ssr-request';
import type { WebOrigins } from './app/hosts';

import { applicationMount } from '@visomi-stack/web-shared-observability';
import {
  type Observability,
  type createBrowserTelemetry,
  HttpError,
  httpErrorHandler,
  httpObservability,
  securityHeaders,
  setHttpOperation,
} from '@visomi-stack/web-backend-shared';

export function createAngularApp(
  clientDirectory: string,
  surface: 'auth' | 'app' | 'vault',
  options: {
    origins?: WebOrigins;
    observability?: Observability;
    browserTelemetry?: Pick<ReturnType<typeof createBrowserTelemetry>, 'context' | 'router'>;
    errorMode?: 'managed' | 'inherited';
    helmetMode?: 'managed' | 'inherited';
    trustProxy?: string[] | 1;
    webPushEnabled?: boolean;
    pushAssets?: RequestHandler;
    authContext?: (request: Request) => AuthRenderContext;
  } = {},
) {
  const app = express();
  const mount = options.origins?.mode === 'single' ? applicationMount : '';
  const origin = publicOrigin(options.origins, surface);
  const localPath = (request: Request) => request.path.slice(mount.length);

  const proxyPolicy = createSsrProxyPolicy({
    ...process.env,
    AUTH_ORIGIN: origin ?? process.env['AUTH_ORIGIN'],
  });
  let engine: AngularNodeAppEngine | undefined;

  app.disable('x-powered-by');

  if (options.trustProxy) {
    app.set('trust proxy', options.trustProxy);
  }

  if (options.observability) {
    app.use(httpObservability(options.observability), (_request, response, next) => {
      setHttpOperation(response, 'app.render');
      next();
    });

    app.use('/telemetry', (_request, response, next) => {
      setHttpOperation(response, 'observability.browser.intake');
      next();
    });

    app.use('/telemetry/visits', (_request, response, next) => {
      setHttpOperation(response, 'observability.visits');
      next();
    });
  }

  if ((options.helmetMode ?? 'managed') === 'managed') {
    app.use(securityHeaders({ nonce: true, isolated: true, wasm: surface === 'vault' }));
  }

  if (options.browserTelemetry) {
    app.use(options.browserTelemetry.context);
    app.use('/telemetry', options.browserTelemetry.router);
  }

  app.get(surface === 'vault' ? [] : ['/telemetry/config', '/telemetry/visits/config'], (_request, response) =>
    response.set('cache-control', 'no-store').json({ enabled: false }),
  );

  app.use((request, response, next) => {
    let path: string;

    try {
      path = decodeURIComponent(request.path).toLowerCase();
    } catch {
      response.status(400).json({ error: 'request_invalid' });

      return;
    }

    if (path.endsWith('.map')) {
      response.status(404).json({ error: 'not_found' });

      return;
    }

    next();
  });

  app.get('/', (_request, response) => response.redirect(302, '/en/'));

  if (options.pushAssets) {
    app.use(options.pushAssets);
  }

  const serveAssets = serveStatic(clientDirectory, {
    index: false,
    redirect: false,
    setHeaders: (response, file) => {
      if (file.endsWith('/push-worker.js')) {
        response.setHeader('Cache-Control', 'no-cache');
      }
    },
  });

  app.use(`${mount}/brand`, serveStatic(resolve(clientDirectory, 'en/brand'), { index: false, redirect: false }));

  app.use(mount || '/', (request, response, next) => {
    // The preceding guard validates encoding; HTML must pass through Angular and nonce substitution.
    if (decodeURIComponent(request.path).toLowerCase().endsWith('.html')) {
      next();

      return;
    }

    serveAssets(request, response, next);
  });
  const key = randomBytes(32);
  const limits = {
    windowMs: 60_000,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_request, _response, next) => next(new HttpError(429, 'rate_limited')),
    logger: { error: () => undefined, warn: () => undefined },
  } satisfies Parameters<typeof rateLimit>[0];

  const documents = Router();

  documents.use((request, response, next) => {
    if (!/^\/(?:en|es)(?:\/|$)/.test(localPath(request))) {
      next('router');

      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.set('allow', 'GET, HEAD');
      next(new HttpError(405, 'method_not_allowed'));

      return;
    }

    const destination = request.get('sec-fetch-dest');

    if ((destination && !['document', 'frame', 'iframe'].includes(destination)) || !request.accepts('html')) {
      next('router');

      return;
    }

    next();
  });

  documents.use(
    rateLimit({
      ...limits,
      limit: 60,
      // Scope transient counters without retaining the client's network address.
      keyGenerator: (request) =>
        createHmac('sha256', key)
          .update(ipKeyGenerator(request.ip ?? 'unknown'))
          .digest('hex'),
    }),
    rateLimit({ ...limits, limit: 600, keyGenerator: () => 'ssr' }),
  );

  documents.use((request, response, next) => {
    if (proxyPolicy && !proxyPolicy.accepts(request)) {
      next(new HttpError(400, 'request_invalid'));

      return;
    }

    engine ??= new AngularNodeAppEngine({
      ...proxyPolicy?.engineOptions,
      ...(origin ? { allowedHosts: [new URL(origin).hostname] } : {}),
      ...(mount
        ? {
            trustProxyHeaders: [...(proxyPolicy?.engineOptions.trustProxyHeaders ?? []), 'x-forwarded-prefix'],
          }
        : {}),
    });

    engine
      .handle(mountedRequest(request, mount, proxyPolicy?.engineOptions.trustProxyHeaders), {
        origins: options.origins,
        auth: options.authContext?.(request) ?? { available: false, session: null },
      })
      .then(async (rendered) => {
        if (!rendered) {
          next();

          return;
        }

        rendered.headers.set(
          'cache-control',
          rendered.headers.get('cache-control') === 'private, no-store' ? 'private, no-store' : 'no-store',
        );

        rendered.headers.delete('etag');
        const nonce = response.locals['cspNonce'] as string | undefined;

        if (nonce && rendered.headers.get('content-type')?.includes('text/html')) {
          // Angular also stamps the build-time nonce into its early hydration bootstrap script.
          const html = await rendered.text();
          const headers = new Headers(rendered.headers);

          headers.delete('content-length');
          const base = mount + (/^\/(?:en|es)(?:\/|$)/.exec(localPath(request))?.[0]?.replace(/\/?$/, '/') ?? '/en/');
          // Resolve CLI assets without a base element, which the document policy forbids.
          const installLinks =
            options.webPushEnabled && options.pushAssets
              ? `<link rel="manifest" href="${base}push.webmanifest"><link rel="apple-touch-icon" href="${base}brand/push-192.png">`
              : '';
          const document = html
            .replace('</head>', `${installLinks}</head>`)
            .replace(/<base\b[^>]*>/i, '')
            .replaceAll(/(<(?:script|link)\b[^>]*?\s(?:src|href)=")(?![\w-]+:|\/|#)([^"]+)"/gi, `$1${base}$2"`)
            .replaceAll('__VISOMI_CSP_NONCE__', nonce);

          rendered = new Response(document, {
            status: rendered.status,
            statusText: rendered.statusText,
            headers,
          });
        }

        await writeResponseToNodeResponse(rendered, response);
      })
      .catch(next);
  });

  app.use(documents);

  if ((options.errorMode ?? 'managed') === 'managed') {
    app.use(httpErrorHandler);
  }

  return app;
}

function publicOrigin(origins: WebOrigins | undefined, surface: 'app' | 'auth' | 'vault'): string | undefined {
  return origins?.mode === 'single' ? origins.site : origins?.[surface];
}

function mountedRequest(request: Request, mount: string, trust?: string[]) {
  const incoming = createSsrRequest(request, trust);

  if (!mount) {
    return incoming;
  }

  const url = new URL(incoming.url);

  url.pathname = url.pathname.slice(mount.length);
  incoming.headers.set('x-forwarded-prefix', mount);

  return new globalThis.Request(url, incoming);
}
