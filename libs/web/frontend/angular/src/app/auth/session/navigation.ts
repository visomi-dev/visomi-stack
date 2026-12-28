import { Location } from '@angular/common';
import { inject, RESPONSE_INIT } from '@angular/core';
import { Router, type CanActivateFn, type CanMatchFn } from '@angular/router';

import { Hosts } from '../../hosts';

import { isAdminSession, Session } from './session';
import type { SessionSnapshot } from './models';

import { authPath, safeReturnTo } from '@visomi-stack/web-shared-observability';

export { safeReturnTo };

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

export const anonymousGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);
  const hosts = inject(Hosts);

  await session.load();

  return session.status() !== 'ready' || session.snapshot().access === 'anonymous'
    ? true
    : router.parseUrl(authPath(destination(session.snapshot()), hosts.single));
};
export const fullGuard: CanActivateFn = async (_route, state) => {
  const location = inject(Location);
  const hosts = inject(Hosts);
  const session = inject(Session);
  const router = inject(Router);

  await session.load();

  if (session.full()) {
    return true;
  }

  const target = session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in';

  const returnTo =
    target === '/sign-in' ? safeReturnTo(state.url, location.prepareExternalUrl('/'), hosts.single) : null;

  return router.createUrlTree([authPath(target, hosts.single)], { queryParams: returnTo ? { returnTo } : {} });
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
  const hosts = inject(Hosts);

  await session.load();

  return session.status() === 'ready' && session.snapshot().access === 'unverified'
    ? true
    : router.parseUrl(
        authPath(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in', hosts.single),
      );
};
export const enrollmentGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);
  const hosts = inject(Hosts);

  await session.load();

  return session.status() === 'ready' && ['recovery', 'enrollment'].includes(session.snapshot().access)
    ? true
    : router.parseUrl(
        authPath(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in', hosts.single),
      );
};
export const entryGuard: CanActivateFn = async () => {
  const session = inject(Session);
  const router = inject(Router);
  const hosts = inject(Hosts);

  await session.load();

  return router.parseUrl(
    authPath(session.status() === 'ready' ? destination(session.snapshot()) : '/sign-in', hosts.single),
  );
};
