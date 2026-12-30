import type { Request } from 'express';

import type { Surface } from './web-origins';

import { vaultPageHeader } from '@visomi-stack/web-shared-observability';

const accountReads = new Set(['/auth/providers', '/auth/methods', '/auth/sessions', '/auth/passkeys']);
const accountWrites = new Set([
  '/auth/email/change/request',
  '/auth/email/change/verify',
  '/auth/challenges/resend',
  '/auth/password/add',
  '/auth/password/change',
  '/auth/password/remove',
  '/auth/sessions/revoke-others',
  '/auth/device-approval/review',
  '/auth/device-approval/approve',
  '/auth/device-approval/deny',
  '/auth/totp/setup',
  '/auth/totp/confirm',
  '/auth/recovery-codes/regenerate',
]);
const authWrites = new Set([
  '/auth/native/validate',
  '/auth/native/authorize',
  '/auth/native/exchange',
  '/auth/email/request',
  '/auth/email/verify',
  '/auth/challenges/resend',
  '/auth/password/sign-up',
  '/auth/password/sign-in',
  '/auth/password/verify',
  '/auth/password/reset/request',
  '/auth/password/reset/complete',
  '/auth/recovery/request',
  '/auth/recovery/verify',
  '/auth/recovery/password',
  '/auth/recovery/password/complete',
  '/auth/reauth/password/start',
  '/auth/reauth/password/complete',
  '/auth/google/start',
  '/auth/google/complete',
  '/auth/google/email/verify',
  '/auth/passkeys/registration/options',
  '/auth/passkeys/registration/verify',
  '/auth/passkeys/authentication/options',
  '/auth/passkeys/authentication/verify',
  '/auth/device-approval/request',
  '/auth/device-approval/status',
  '/auth/device-approval/consume',
  '/auth/device-approval/cancel',
]);

export function servesApi(surface: Surface, method: string, path: string): boolean {
  path = path.replace(/\/$/, '');
  const verb = method === 'HEAD' ? 'GET' : method;

  if ((verb === 'GET' && path === '/auth/session') || (verb === 'POST' && path === '/auth/logout')) {
    return true;
  }

  switch (surface) {
    case 'auth':
      return authApi(verb, path);
    case 'vault':
      return vaultApi(verb, path);
    case 'app':
      return /^\/(?:example\/cloud|admin\/observability)(?:\/|$)/.test(path) || accountApi(verb, path);
  }
}

export function singleApi(method: string, path: string): boolean {
  if (/^\/auth\/google\/(?:callback|pending)\/?$/.test(path)) {
    return method === 'GET';
  }

  if (path.replace(/\/$/, '') === '/auth/google/complete') {
    return false;
  }

  return (
    (['GET', 'HEAD'].includes(method) && /^\/(?:openapi\.json)?$/.test(path)) ||
    (['auth', 'app', 'vault'] as const).some((owner) => servesApi(owner, method, path))
  );
}

function authApi(method: string, path: string): boolean {
  switch (method) {
    case 'GET':
      return path === '/auth/methods' || path === '/auth/providers';
    case 'POST':
      return authWrites.has(path);
    case 'DELETE':
      return /^\/auth\/google\/[\w-]+$/.test(path);
    default:
      return false;
  }
}

function accountApi(method: string, path: string): boolean {
  switch (method) {
    case 'GET':
      return accountReads.has(path);
    case 'POST':
      return accountWrites.has(path);
    case 'PATCH':
      return /^\/auth\/passkeys\/[\w-]+$/.test(path);
    case 'DELETE':
      return path === '/auth/totp' || /^\/auth\/(?:passkeys|sessions)\/[\w-]+$/.test(path);
    default:
      return false;
  }
}

function vaultApi(method: string, path: string): boolean {
  if (path === '/notifications/push') {
    return ['GET', 'PUT', 'DELETE'].includes(method);
  }

  if (path === '/notifications/push/test') {
    return method === 'POST';
  }

  if (path === '/example/vault/recovery-authentication') {
    return method === 'GET';
  }

  if (
    /^\/example\/vault\/tenants\/[^/]+\/scopes\/[^/]+\/domains\/[^/]+\/(?:recovery-copies|devices\/replace-recovery)$/.test(
      path,
    )
  ) {
    return method === 'POST';
  }

  if (/^\/example\/vault(?:\/|$)/.test(path)) {
    return true;
  }

  return (
    (method === 'GET' && path === '/auth/passkeys/vault-credentials') ||
    (method === 'POST' && /^\/auth\/passkeys\/vault\/(?:registration|authentication)\/(?:options|verify)$/.test(path))
  );
}

export function privateApiRequest(request: Request, mount = ''): boolean {
  if (mount && !request.path.toLowerCase().startsWith(`${mount}/`)) {
    return false;
  }

  const path = request.path.slice(mount.length);

  if (/^\/auth\/google\/callback\/?$/i.test(path)) {
    return true;
  }

  if (/^\/(?:notifications|example\/vault|auth\/passkeys\/vault(?:-credentials)?)(?:\/|$)/i.test(path)) {
    return true;
  }

  // The hint only opts shared session requests out of observation.
  return request.get(vaultPageHeader) === '1' && /^\/auth\/(?:session|logout)\/?$/i.test(path);
}
