import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse, type HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, from, switchMap, throwError } from 'rxjs';

import { Session } from './session';

import { isMountedVaultPath, vaultPageHeader } from '@visomi-stack/web-shared-observability';

export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const location = inject(DOCUMENT).location;
  const origin = location?.origin;
  const url = new URL(request.url, origin || 'http://localhost');

  if (!origin || url.origin !== origin || !url.pathname.startsWith('/api/')) {
    return next(request);
  }

  const outgoing =
    isMountedVaultPath(location.pathname) && /^\/api\/auth\/(?:session|logout)\/?$/.test(url.pathname)
      ? request.clone({ setHeaders: { [vaultPageHeader]: '1' } })
      : request;

  if (['GET', 'HEAD', 'OPTIONS'].includes(outgoing.method)) {
    return next(outgoing);
  }

  const session = inject(Session);

  return from(session.token()).pipe(
    switchMap((token) => next(outgoing.clone({ setHeaders: { 'X-CSRF-Token': token } }))),
    catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.error?.error === 'csrf_invalid') {
        session.invalidateToken();
      }

      return throwError(() => error);
    }),
  );
};
