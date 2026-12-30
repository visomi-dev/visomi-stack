import type { Routes } from '@angular/router';

import {
  anonymousGuard,
  enrollmentGuard,
  entryGuard,
  fullGuard,
  unverifiedGuard,
} from '@visomi-stack/web-angular/app/auth/session/navigation';
import { NotFound } from '@visomi-stack/web-angular/app/not-found/not-found';
import { PrivacySettings } from '@visomi-stack/web-angular/app/observability/privacy-settings';
import { authPage } from '@visomi-stack/web-shared-observability';

export const authRoutes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [entryGuard], component: NotFound },
  { path: 'privacy/settings', component: PrivacySettings },
  {
    path: '',
    loadComponent: () => import('./auth/layouts/auth-layout/auth-layout').then((m) => m.AuthLayout),
    children: [
      {
        path: authPage.enrollPasskey,
        canActivate: [fullGuard],
        loadComponent: () => import('./auth/passkeys/enroll/enroll-passkey').then((m) => m.EnrollPasskey),
      },
      {
        path: authPage.manageGoogle,
        canActivate: [fullGuard],
        loadComponent: () => import('./auth/google/manage/manage').then((m) => m.ManageGoogle),
      },
      {
        path: authPage.nativeSignIn,
        loadComponent: () => import('./auth/native/sign-in').then((m) => m.NativeSignIn),
      },
      {
        path: authPage.signIn,
        pathMatch: 'full',
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/passkeys/sign-in/sign-in').then((m) => m.SignIn),
      },
      {
        path: authPage.signUp,
        pathMatch: 'full',
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/passkeys/sign-up/sign-up').then((m) => m.SignUp),
      },
      {
        path: authPage.passwordSignIn,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/password/credentials/credentials').then((m) => m.PasswordCredentials),
      },
      {
        path: authPage.passwordSignUp,
        canActivate: [anonymousGuard],
        data: { signup: true },
        loadComponent: () => import('./auth/password/credentials/credentials').then((m) => m.PasswordCredentials),
      },
      {
        path: authPage.verifySignIn,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/password/verify/verify').then((m) => m.PasswordVerify),
      },
      {
        path: authPage.verifyEmail,
        canActivate: [unverifiedGuard],
        loadComponent: () => import('./auth/email/verify/verify').then((m) => m.EmailVerify),
      },
      {
        path: authPage.forgotPassword,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/password/reset-request/reset-request').then((m) => m.ResetRequest),
      },
      {
        path: authPage.resetPassword,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/password/reset/reset').then((m) => m.PasswordReset),
      },
      {
        path: authPage.verifyGoogleEmail,
        loadComponent: () => import('./auth/google/verify/verify').then((m) => m.GoogleVerify),
      },
      {
        path: authPage.reauthenticate,
        canActivate: [fullGuard],
        loadComponent: () => import('./auth/session/reauthenticate/reauthenticate').then((m) => m.Reauthenticate),
      },
      {
        path: authPage.recovery,
        pathMatch: 'full',
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/recovery/request/request').then((m) => m.RecoveryRequest),
      },
      {
        path: authPage.verifyRecovery,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/recovery/verify/verify').then((m) => m.RecoveryVerify),
      },
      {
        path: authPage.enrollRecovery,
        canActivate: [enrollmentGuard],
        loadComponent: () => import('./auth/recovery/enroll/enroll').then((m) => m.Enroll),
      },
      {
        path: authPage.deviceApproval,
        canActivate: [anonymousGuard],
        loadComponent: () => import('./auth/devices/request/request').then((m) => m.DeviceApproval),
      },
    ],
  },
];

export const appRoutes: Routes = [
  ...authRoutes,
  {
    path: '**',
    component: NotFound,
  },
];
