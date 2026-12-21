import type { Routes } from '@angular/router';

import { fullGuard } from '@visomi-stack/web-angular/app/auth/session/navigation';
import { NotFound } from '@visomi-stack/web-angular/app/not-found/not-found';
import { HostEntry } from '@visomi-stack/web-angular/app/host-entry/host-entry';

export const appRoutes: Routes = [
  {
    path: 'auth/sign-in',
    component: HostEntry,
    data: { path: '/auth/sign-in' },
  },
  { path: '', pathMatch: 'full', redirectTo: 'db-example/vault' },
  {
    path: '',
    canActivate: [fullGuard],
    canActivateChild: [fullGuard],
    loadComponent: () => import('./layouts/vault-layout/vault-layout').then((m) => m.VaultLayout),
    children: [
      { path: 'security', loadComponent: () => import('./auth/session/security/security').then((m) => m.Security) },
      {
        path: 'db-example',
        pathMatch: 'full',
        loadComponent: () => import('./db/example/example').then((m) => m.DatabaseExampleRoute),
      },
      {
        path: 'db-example/:tenantId/:scopeId/:objectId',
        loadComponent: () => import('./db/example/example').then((m) => m.DatabaseExampleRoute),
      },
      { path: '', loadChildren: () => import('./db/example/vault/vault-routes').then((m) => m.vaultRoutes) },
    ],
  },
  {
    path: '**',
    component: NotFound,
  },
];
