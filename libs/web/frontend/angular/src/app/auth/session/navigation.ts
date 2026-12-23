import { Location } from '@angular/common';
import { inject, RESPONSE_INIT } from '@angular/core';
import { Router, type CanActivateFn, type CanMatchFn } from '@angular/router';

import { isAdminSession, Session } from './session';
import type { SessionSnapshot } from './models';

const uuidPathSegment = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const cloudReturnPath = new RegExp(`^/db-example/cloud(?:/(?:join|${uuidPathSegment}/${uuidPathSegment}))?$`);
const hybridReturnPath = new RegExp(`^/db-example(?:/${uuidPathSegment}/${uuidPathSegment}/${uuidPathSegment})?$`);
const vaultReturnUuid =
  /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;

export function destination(session: SessionSnapshot): string {
  switch (session.access) {
    case 'unverified':
      return '/verify-email';
    case 'recovery':
    case 'enrollment':
      return '/recovery/enroll';
    case 'full':
      return session.user?.emailVerified ? '/home' : '/sign-in';
    default:
      return '/sign-in';
  }
}

export function safeReturnTo(value: string | null, base: string): string | null {
  if (
    !value ||
    value.includes('\\') ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    return null;
  }

  let path = value.replace(/^\/app\/(?:en|es)(?=\/|$)/, '') || '/';

  if (path.startsWith(base)) {
    path = `/${path.slice(base.length)}`;
  }

  if (!path.startsWith('/') || path.startsWith('//')) {
    return null;
  }

  const pathname = path.split(/[?#]/, 1)[0];

  if (/^\/(?:db-example\/vault\/?|(?:vault\/)?unlock\/?|)$/.test(pathname)) {
    return vaultReturn(path, pathname);
  }

  if (cloudReturnPath.test(pathname) || hybridReturnPath.test(pathname)) {
    return path === pathname ? pathname : null;
  }

  if (
    !/^\/(?:home|account|security(?:\/(?:passkeys|password|google|totp|recovery-codes|sessions|devices\/review))?)\/?$/.test(
      pathname,
    )
  ) {
    return null;
  }

  return accountReturn(path, pathname);
}

function vaultReturn(path: string, pathname: string): string | null {
  if (path === pathname) {
    return /\/unlock\/?$/.test(pathname) ? null : '/';
  }

  const { hash, searchParams } = new URL(path, 'https://internal.invalid');
  const target = {
    tenantId: searchParams.get('tenantId') ?? '',
    scopeId: searchParams.get('scopeId') ?? '',
    objectId: searchParams.get('objectId') ?? '',
  };

  return !hash && searchParams.size === 3 && Object.values(target).every((id) => vaultReturnUuid.test(id))
    ? `/?${new URLSearchParams(target)}`
    : null;
}

function accountReturn(path: string, pathname: string): string | null {
  const url = new URL(path, 'https://internal.invalid');

  if (pathname === '/security' && url.searchParams.has('tenantId')) {
    const keys = ['tenantId', 'scopeId', 'objectId'];
    const backed = url.searchParams.get('sample') === 'vault-backup';

    const recovering = backed && !url.searchParams.has('requestId') && url.searchParams.get('recover') === 'words';

    if (backed && url.searchParams.has('requestId')) {
      keys.push('requestId');
    }

    return !url.hash &&
      url.searchParams.size === keys.length + Number(backed) + Number(recovering) &&
      keys.every((key) => vaultReturnUuid.test(url.searchParams.get(key) ?? ''))
      ? pathname + url.search
      : null;
  }

  if (
    url.search &&
    !(
      pathname === '/security/devices/review' &&
      url.searchParams.size === 1 &&
      /^[a-f0-9-]{36}$/.test(url.searchParams.get('requestId') ?? '')
    )
  ) {
    return null;
  }

  return pathname + url.search;
}

export const anonymousGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  return session.status() !== 'ready' || session.snapshot().access === 'anonymous'
    ? true
    : router.parseUrl(destination(session.snapshot()));
};
export const fullGuard: CanActivateFn = async (_route, state) => {
  const location = inject(Location);
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  if (session.full()) {
    return true;
  }

  const target = session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in';

  const returnTo = target === '/sign-in' ? safeReturnTo(state.url, location.prepareExternalUrl('/')) : null;

  return router.createUrlTree([target], { queryParams: returnTo ? { returnTo } : {} });
};

export const adminGuard: CanMatchFn = async () => {
  const session = inject(Session);
  const response = inject(RESPONSE_INIT, { optional: true });

  if (response) {
    const headers = new Headers(response.headers);

    headers.set('Cache-Control', 'private, no-store');
    response.headers = headers;
  }

  await session.load();

  return isAdminSession(session);
};
export const unverifiedGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  return session.status() === 'ready' && session.snapshot().access === 'unverified'
    ? true
    : router.parseUrl(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in');
};
export const enrollmentGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  return session.status() === 'ready' && ['recovery', 'enrollment'].includes(session.snapshot().access)
    ? true
    : router.parseUrl(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in');
};
export const entryGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  return router.parseUrl(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in');
};
