import { inject } from '@angular/core';
import type { Routes } from '@angular/router';

import { adminGuard, fullGuard } from '@visomi-stack/web-angular/app/auth/session/navigation';
import { NotFound } from '@visomi-stack/web-angular/app/not-found/not-found';
import { HostEntry } from '@visomi-stack/web-angular/app/host-entry/host-entry';
import { PrivacySettings } from '@visomi-stack/web-angular/app/observability/privacy-settings';
import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { authPage, authSegment, vaultSegment } from '@visomi-stack/web-shared-observability';

const single = () => inject(Hosts).single;

export const appRoutes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'home' },
  {
    path: authSegment,
    canMatch: [single],
    loadChildren: () => import('@visomi-stack/web-auth/routes').then((m) => m.authRoutes),
  },
  {
    path: vaultSegment,
    canMatch: [single],
    loadChildren: () => import('@visomi-stack/web-vault/routes').then((m) => m.vaultRoutes),
  },
  {
    path: 'sign-in',
    canMatch: [() => !single()],
    component: HostEntry,
    data: { path: '/sign-in' },
  },
  {
    path: 'security/google',
    canMatch: [() => !single()],
    component: HostEntry,
    data: { path: '/google/manage' },
  },
  { path: 'security/google', canMatch: [single], redirectTo: `${authSegment}/${authPage.manageGoogle}` },
  {
    path: 'privacy/settings',
    component: PrivacySettings,
  },
  { path: 'foundations', loadComponent: () => import('./foundations/foundations').then((m) => m.Foundations) },
  {
    path: 'db-example/cloud/join',
    loadComponent: () => import('./db/example/cloud/join/cloud-join').then((m) => m.CloudJoin),
  },
  {
    path: '',
    canActivate: [fullGuard],
    canActivateChild: [fullGuard],
    loadComponent: () =>
      import('./layouts/authenticated-layout/authenticated-layout').then((m) => m.AuthenticatedLayout),
    children: [
      {
        path: 'db-example/cloud',
        loadComponent: () => import('./db/example/cloud/cloud-example').then((m) => m.CloudExample),
      },
      {
        path: 'db-example/cloud/:tenantId/:scopeId',
        loadComponent: () => import('./db/example/cloud/cloud-example').then((m) => m.CloudExample),
      },
      { path: 'home', loadComponent: () => import('./home/home').then((m) => m.Home) },
      {
        path: 'admin/observability',
        canMatch: [adminGuard],
        loadComponent: () => import('./observability/dashboard/dashboard').then((m) => m.ObservabilityDashboard),
      },
      { path: 'account', loadComponent: () => import('./auth/email/account/account').then((m) => m.Account) },
      {
        path: 'security',
        pathMatch: 'full',
        loadComponent: () => import('./auth/session/security/security').then((m) => m.Security),
      },
      {
        path: 'security/passkeys',
        loadComponent: () => import('./auth/passkeys/manage/manage').then((m) => m.ManagePasskeys),
      },
      {
        path: 'security/password',
        loadComponent: () => import('./auth/password/manage/manage').then((m) => m.ManagePassword),
      },
      { path: 'security/totp', loadComponent: () => import('./auth/totp/manage/manage').then((m) => m.ManageTotp) },
      {
        path: 'security/recovery-codes',
        loadComponent: () => import('./auth/totp/backup-codes/backup-codes').then((m) => m.BackupCodes),
      },
      {
        path: 'security/sessions',
        loadComponent: () => import('./auth/session/sessions/sessions').then((m) => m.Sessions),
      },
      {
        path: 'security/devices/review',
        loadComponent: () => import('./auth/devices/review/review').then((m) => m.DeviceReview),
      },
    ],
  },
  {
    path: '**',
    component: NotFound,
  },
];
