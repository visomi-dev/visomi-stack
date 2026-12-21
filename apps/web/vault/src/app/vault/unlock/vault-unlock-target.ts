import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';

import { safeReturnTo } from '@visomi-stack/web-angular/app/auth/session/navigation';

export const vaultUnlockTargetGuard: CanActivateFn = (_route, state) => {
  const location = inject(Location);
  const router = inject(Router);
  const destination = safeReturnTo(state.url, location.prepareExternalUrl('/'));

  if (destination?.startsWith('/?')) {
    return true;
  }

  return router.createUrlTree(['/']);
};
