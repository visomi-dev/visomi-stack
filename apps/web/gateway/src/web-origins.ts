import type { IncomingMessage } from 'node:http';

import type { Request, RequestHandler } from 'express';

export type Surface = 'auth' | 'app' | 'vault';
export type WebOrigins = Record<Surface | 'site', string>;

export function webOrigins(environment: NodeJS.ProcessEnv, port: number): WebOrigins {
  const production = environment['NODE_ENV'] === 'production';
  const configured = (name: string, host: string): string => {
    const value = environment[name]?.trim();

    if (value) {
      return value;
    }

    if (production) {
      throw new Error('gateway_configuration_invalid');
    }

    return `http://${host}.stack.localhost:${port}`;
  };
  const origins = {
    site: configured('SITE_ORIGIN', 'site'),
    auth: configured('AUTH_ORIGIN', 'auth'),
    app: configured('APP_ORIGIN', 'app'),
    vault: configured('VAULT_ORIGIN', 'vault'),
  };
  const urls = Object.values(origins).map((origin) => {
    const url = new URL(origin);

    if (
      url.origin !== origin ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname.endsWith('.localhost')))
    ) {
      throw new Error('gateway_configuration_invalid');
    }

    return url;
  });

  if (
    new Set(urls.map((url) => url.hostname)).size !== urls.length ||
    new Set(urls.map((url) => url.protocol)).size !== 1
  ) {
    throw new Error('gateway_configuration_invalid');
  }

  return origins;
}

export function hasHost(request: IncomingMessage, origin: string): boolean {
  const host = new URL(origin).host;

  return (
    request.headers.host === host &&
    request.rawHeaders.filter((name, index) => index % 2 === 0 && name.toLowerCase() === 'host').length === 1 &&
    (request.headers['x-forwarded-host'] === undefined || request.headers['x-forwarded-host'] === host)
  );
}

export function rejectForeignOrigin(origin: string): RequestHandler {
  return (request, response, next) => {
    if (request.headers.origin !== undefined && request.headers.origin !== origin) {
      response.status(403).set('cache-control', 'no-store').json({ error: 'csrf_invalid' });

      return;
    }

    response.locals['requestOrigin'] = origin;
    next();
  };
}

export function localizedDocument(request: Request): boolean {
  return (
    ['GET', 'HEAD'].includes(request.method) &&
    /^\/app\/(?:en|es)(?:\/|$)/.test(request.path) &&
    !/\.[a-z0-9]+$/i.test(request.path) &&
    Boolean(request.accepts('html'))
  );
}

export function documentOwner(path: string, query?: Request['query']): Surface {
  if (/^\/auth(?:\/|$)/.test(path)) {
    return 'auth';
  }

  if (/^\/(?:vault(?:\/|$)|db-example(?:\/|$))/.test(path) && !/^\/db-example\/cloud(?:\/|$)/.test(path)) {
    return 'vault';
  }

  return path === '/security' && (query?.['sample'] === 'vault-backup' || query?.['tenantId'] !== undefined)
    ? 'vault'
    : 'app';
}

export function continuationPath(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    /[\\#]/.test(value) ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    return undefined;
  }

  const path = value.split('?', 1)[0];

  if (
    /^\/app\/(?:en|es)\/(?:home|account|security(?:\/(?:passkeys|password|totp|recovery-codes|sessions|devices\/review))?|admin\/observability|db-example(?:\/(?:vault|cloud)(?:\/(?:join|[\da-f-]{36}\/[\da-f-]{36}))?)?|vault\/unlock)\/?$/.test(
      path,
    )
  ) {
    return value;
  }

  return undefined;
}
