import type { IncomingMessage } from 'node:http';

import type { Request, RequestHandler } from 'express';

import { isVaultPath, legacyVaultPath } from '@visomi-stack/web-shared-observability';

export type Surface = 'auth' | 'app' | 'vault';
export type SplitOrigins = Record<Surface | 'site', string>;
export type WebOrigins =
  { mode: 'single'; site: string; retired?: Partial<Record<Surface, string>> } | ({ mode: 'split' } & SplitOrigins);

const surfaces = ['auth', 'app', 'vault'] as const;
const pushAssetPath =
  /^\/app\/(?:en|es)\/(?:push-worker\.js|push-config\.js|push\.webmanifest|brand\/push-(?:192|512)\.png)$/;

export function webOrigins(environment: NodeJS.ProcessEnv, port: number): WebOrigins {
  const site = originValue(environment, 'SITE_ORIGIN');
  const configured = surfaces.map((surface) => originValue(environment, `${surface.toUpperCase()}_ORIGIN`));
  const retired = surfaces.flatMap((surface) => {
    const value = originValue(environment, `REDIRECT_${surface.toUpperCase()}_ORIGIN`);

    return value ? [[surface, value] as const] : [];
  });
  const split = configured.some(Boolean);

  if (split && (!site || configured.some((value) => !value) || retired.length > 0)) {
    throw invalid();
  }

  if (!site && environment['NODE_ENV'] === 'production') {
    throw invalid();
  }

  const primary = site ?? `http://stack.localhost:${port}`;
  const values = [
    primary,
    ...configured.filter((value): value is string => Boolean(value)),
    ...retired.map(([, value]) => value),
  ];
  const urls = values.map((value) => parseOrigin(value, split));

  if (
    new Set(urls.map((url) => url.hostname)).size !== urls.length ||
    (split && new Set(urls.map((url) => url.protocol)).size !== 1)
  ) {
    throw invalid();
  }

  validateRpIds(environment, split ? urls[1] : urls[0], split ? urls[3] : urls[0]);

  return split
    ? { mode: 'split', site: primary, auth: configured[0]!, app: configured[1]!, vault: configured[2]! }
    : { mode: 'single', site: primary, ...(retired.length ? { retired: Object.fromEntries(retired) } : {}) };
}

function validateRpIds(environment: NodeJS.ProcessEnv, auth: URL, vault: URL): void {
  for (const [name, url] of [
    ['AUTH_RP_ID', auth],
    ['VAULT_RP_ID', vault],
  ] as const) {
    if (environment[name] && environment[name] !== url.hostname) {
      throw invalid();
    }
  }
}

function originValue(environment: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = environment[name]?.trim();

  return value?.length ? value : undefined;
}

function invalid(): Error {
  return new Error('gateway_configuration_invalid');
}

function parseOrigin(value: string, split: boolean): URL {
  const url = URL.canParse(value) ? new URL(value) : undefined;

  if (url?.origin !== value) {
    throw invalid();
  }

  if (url.protocol === 'https:') {
    return url;
  }

  const loopback = !split && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

  if (url.protocol !== 'http:' || !(loopback || url.hostname.endsWith('.localhost'))) {
    throw invalid();
  }

  return url;
}

export function hasHost(request: Pick<IncomingMessage, 'headers' | 'rawHeaders'>, origin: string): boolean {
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

export function localizedDocument(request: Request, path = request.path): boolean {
  return (
    ['GET', 'HEAD'].includes(request.method) &&
    /^\/(?:en|es)(?:\/|$)/.test(path) &&
    !/\.[a-z0-9]+$/i.test(path) &&
    Boolean(request.accepts('html'))
  );
}

export function applicationDocument(request: Request, path?: string): boolean {
  const destination = request.get('sec-fetch-dest');

  return (!destination || ['document', 'frame', 'iframe'].includes(destination)) && localizedDocument(request, path);
}

export function redirectQuery(originalUrl: string): string {
  const start = originalUrl.indexOf('?');

  return start === -1 ? '' : `?${originalUrl.slice(start + 1)}`;
}

export function documentOwner(path: string, query: Request['query']): Surface {
  if (/^\/auth(?:\/|$)/.test(path)) {
    return 'auth';
  }

  const params = new URLSearchParams();

  if (query?.['tenantId'] !== undefined) {
    params.set('tenantId', '');
  }

  if (query?.['sample'] === 'vault-backup') {
    params.set('sample', 'vault-backup');
  }

  return /^\/vault(?:\/|$)/.test(path) || legacyVaultPath(path, params) ? 'vault' : 'app';
}

export function privateDocument(request: Request): boolean {
  let path = request.path;

  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the original path for documents rejected by the encoding guard.
  }

  const legacy = legacyDocument(path.toLowerCase());
  const query = new URLSearchParams(request.originalUrl.slice(request.path.length));

  return (
    pushAssetPath.test(path) ||
    isVaultPath(path) ||
    Boolean(legacy && singleLegacyVaultPath(currentPath('auth', legacy.path), query))
  );
}

export function singleLegacyVaultPath(path: string, query: URLSearchParams): boolean {
  return /^\/unlock\/?$/.test(path) || legacyVaultPath(path, query);
}

export function legacyRedirect(origins: SplitOrigins, surface: keyof SplitOrigins): RequestHandler {
  return (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return next();
    }

    const legacy = legacyDocument(request.path);

    if (!legacy) {
      return next();
    }

    const { locale, path } = legacy;
    const owner = surface === 'site' ? documentOwner(path, request.query) : surface;
    const origin = surface === 'site' ? origins[owner] : '';
    const query = redirectQuery(request.originalUrl);

    return response
      .set('cache-control', 'no-store')
      .redirect(302, `${origin}/${locale}${currentPath(owner, path)}${query}`);
  };
}

export function legacyDocument(value: string) {
  const match = /^\/app\/(en|es)(\/.*)?$/.exec(value);

  return match ? { locale: match[1] === 'es' ? 'es' : 'en', path: match[2] ?? '/' } : undefined;
}

export function currentPath(surface: Surface, path: string): string {
  if (surface === 'auth') {
    return path.replace(/^\/auth(?=\/|$)/, '') || '/';
  }

  if (surface === 'vault') {
    if (/^\/db-example\/vault\/?$/.test(path)) {
      return '/';
    }

    return path.replace(/^\/(?:vault(?=\/|$)|auth(?=\/sign-in\/?$))/, '') || '/';
  }

  return path.replace(/^\/auth(?=\/sign-in\/?$)/, '');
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

  const [requested] = value.split('?', 1);
  const legacy = legacyDocument(requested);
  const path = legacy ? `/${legacy.locale}${currentPath('vault', legacy.path)}` : requested;

  if (
    /^\/(?:en|es)\/(?:$|(?:home|account|notifications|security(?:\/(?:passkeys|password|totp|recovery-codes|sessions|devices\/review))?|admin\/observability|db-example(?:\/cloud(?:\/(?:join|[\da-f-]{36}\/[\da-f-]{36}))?|(?:\/[\da-f-]{36}){3})?|unlock)\/?$)/.test(
      path,
    )
  ) {
    return safeReturnQuery(path, path + value.slice(requested.length));
  }

  return undefined;
}

export function continuationSurface(target: string): 'app' | 'vault' {
  const [path, query] = target.split('?', 2);
  const route = path.slice(3);

  if (route === '/' || /^\/unlock\/?$/.test(route)) {
    return 'vault';
  }

  return documentOwner(route.replace(/\/$/, ''), Object.fromEntries(new URLSearchParams(query))) === 'vault'
    ? 'vault'
    : 'app';
}

function safeReturnQuery(path: string, value: string): string {
  const { searchParams } = new URL(value, 'https://internal.invalid');
  const route = path.slice(3).replace(/\/$/, '');
  const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
  let keys: string[];
  let backup = false;
  let recovering = false;

  switch (route) {
    case '/security/devices/review':
      keys = ['requestId'];
      break;
    case '':
    case '/unlock':
      keys = ['tenantId', 'scopeId', 'objectId'];
      break;
    case '/security':
      keys = ['tenantId', 'scopeId', 'objectId'];
      backup = searchParams.get('sample') === 'vault-backup';

      recovering = backup && !searchParams.has('requestId') && searchParams.get('recover') === 'words';

      if (backup && searchParams.has('requestId')) {
        keys.push('requestId');
      }

      break;
    default:
      return path;
  }

  return searchParams.size === keys.length + Number(backup) + Number(recovering) &&
    keys.every((key) => uuid.test(searchParams.get(key) ?? ''))
    ? value
    : path;
}
