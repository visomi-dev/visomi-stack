import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';

import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { safeReturnTo } from '@visomi-stack/web-angular/app/auth/session/navigation';

export const vaultUnlockTargetGuard: CanActivateFn = (_route, state) => {
  const location = inject(Location);
  const router = inject(Router);
  const hosts = inject(Hosts);
  const destination = safeReturnTo(state.url, location.prepareExternalUrl('/'), hosts.single);

  if (destination?.startsWith(hosts.vaultPath('/?'))) {
    return true;
  }

  return router.createUrlTree([hosts.vaultPath('/')]);
};
