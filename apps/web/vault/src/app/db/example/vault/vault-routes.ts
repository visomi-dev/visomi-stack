import type { Routes } from '@angular/router';

import { DatabaseExample } from '../example';
import { VaultUnlock } from '../../../vault/unlock/vault-unlock';
import { vaultUnlockTargetGuard } from '../../../vault/unlock/vault-unlock-target';
import { confirmVaultExit } from '../vault-exit';

import { VaultExample } from './vault-example';

export const vaultRoutes: Routes = [
  {
    path: '',
    component: VaultExample,
    canDeactivate: [confirmVaultExit],
    data: { backedSample: true },
    // Load both views on entry so an open vault can still be locked and unlocked offline.
    children: [
      { path: '', pathMatch: 'full', component: DatabaseExample },
      {
        path: 'unlock',
        component: VaultUnlock,
        data: { vaultUnlock: true },
        canActivate: [vaultUnlockTargetGuard],
        runGuardsAndResolvers: 'always',
      },
    ],
  },
];
