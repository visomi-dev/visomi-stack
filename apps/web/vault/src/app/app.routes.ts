import type { Routes } from '@angular/router';

import { confirmVaultExit } from './db/example/vault-exit';

import { fullGuard } from '@visomi-stack/web-angular/app/auth/session/navigation';
import { NotFound } from '@visomi-stack/web-angular/app/not-found/not-found';
import { HostEntry } from '@visomi-stack/web-angular/app/host-entry/host-entry';

export const vaultRoutes: Routes = [
  {
    path: '',
    canActivate: [fullGuard],
    canActivateChild: [fullGuard],
    loadComponent: () => import('./layouts/vault-layout/vault-layout').then((m) => m.VaultLayout),
    children: [
      {
        path: 'notifications',
        loadComponent: () => import('./notifications/notifications').then((m) => m.Notifications),
      },
      { path: 'security', loadComponent: () => import('./auth/session/security/security').then((m) => m.Security) },
      {
        path: 'db-example',
        pathMatch: 'full',
        canDeactivate: [confirmVaultExit],
        loadComponent: () => import('./db/example/example').then((m) => m.DatabaseExampleRoute),
      },
      {
        path: 'db-example/:tenantId/:scopeId/:objectId',
        canDeactivate: [confirmVaultExit],
        loadComponent: () => import('./db/example/example').then((m) => m.DatabaseExampleRoute),
      },
      { path: '', loadChildren: () => import('./db/example/vault/vault-routes').then((m) => m.vaultRoutes) },
    ],
  },
];

export const appRoutes: Routes = [
  {
    path: 'sign-in',
    component: HostEntry,
    data: { path: '/sign-in' },
  },
  ...vaultRoutes,
  {
    path: '**',
    component: NotFound,
  },
];
