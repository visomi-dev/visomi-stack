import type { Request, RequestHandler } from 'express';

import { currentPath, legacyDocument, localizedDocument, redirectQuery, type Surface } from './web-origins';

import { applicationMount, authPath, vaultPath } from '@visomi-stack/web-shared-observability';

const mount = '/moved';
const safePath = /^(?:\/[a-z0-9_-]+)*\/?$/i;
const methods = ['GET', 'HEAD'];

export function retiredLocation(request: Request, surface: Surface, site: string): string | undefined {
  const destination = request.get('sec-fetch-dest');

  if (destination && !['document', 'frame', 'iframe'].includes(destination)) {
    return undefined;
  }

  const path = request.path.replace(/^\/app(?=\/)/, '');
  const match = /^\/(en|es)(\/.*)?$/.exec(path);
  const root = path === '/' && methods.includes(request.method) && request.accepts('html');

  if (!(root || (match && localizedDocument(request, path)))) {
    return undefined;
  }

  const locale = match?.[1] === 'es' ? 'es' : 'en';
  const oldPath = match?.[2] ?? '/';

  if (!safePath.test(oldPath)) {
    return undefined;
  }

  const target = movedPath(surface, oldPath);
  const query = redirectQuery(request.originalUrl);

  return `${site}${mount}/${locale}${target}${query}`;
}

function movedPath(surface: Surface, path: string): string {
  const current = currentPath(surface, path);

  switch (surface) {
    case 'auth':
      return current === '/' ? '/auth/sign-in' : `/auth${current}`;
    case 'vault':
      return current === '/sign-in' ? authPath(current, true) : vaultPath(current, true);
    default:
      return authPath(current, true);
  }
}

export const movedDocument: RequestHandler = (request, response, next) => {
  if (!request.path.startsWith(`${mount}/`)) {
    return next();
  }

  const page = legacyDocument(applicationMount + request.path.slice(mount.length));

  if (!page || !methods.includes(request.method) || !safePath.test(page.path)) {
    return response.status(404).set('cache-control', 'no-store').json({ error: 'not_found' });
  }

  const query = redirectQuery(request.originalUrl);

  return response
    .set('clear-site-data', '"cache"')
    .set('cache-control', 'no-store')
    .redirect(302, `${applicationMount}/${page.locale}${page.path}${query}`);
};
