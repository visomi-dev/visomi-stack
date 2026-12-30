import { createHmac } from 'node:crypto';

import { InjectionToken } from '@visomi-stack/backend-shared';
import type { Response } from 'express';

import { parseNativeApps } from '../native/config';

export type AuthConfig = ReturnType<typeof authConfig>;

export const AUTH_CONFIG = new InjectionToken<AuthConfig>('authentication config');

export function authConfig(input: {
  origin: string;
  rpId: string;
  singleOrigin?: true;
  destinations?: { app: string; vault: string };
  secret: string;
  googleClientId?: string;
  googleClientSecret?: string;
  totpKey?: string;
  nativeAppsJson?: string;
  androidPasskeyOrigins?: readonly string[];
}) {
  let origin: URL;

  try {
    origin = new URL(input.origin);
  } catch {
    throw new Error('auth_configuration_invalid');
  }

  if (
    input.totpKey !== undefined &&
    (!/^[A-Za-z0-9_-]{43}$/.test(input.totpKey) || Buffer.from(input.totpKey, 'base64url').length !== 32)
  ) {
    throw new Error('auth_configuration_invalid');
  }

  if (
    !validOrigin(origin, input.origin, input.rpId) ||
    typeof input.secret !== 'string' ||
    Buffer.byteLength(input.secret) < 32
  ) {
    throw new Error('auth_configuration_invalid');
  }

  const secure = requiresSecureSessionCookie(origin);
  const { nativeAppsJson, ...settings } = input;

  return Object.freeze({
    ...settings,
    nativeApps: parseNativeApps(nativeAppsJson),
    androidPasskeyOrigins: validatedAndroidPasskeyOrigins(input.androidPasskeyOrigins),
    ...(input.singleOrigin && !(input.googleClientId?.trim() && input.googleClientSecret?.trim())
      ? { googleClientId: undefined }
      : {}),
    secure,
    cookieName: secure ? '__Host-visomi.sid' : 'visomi.sid',
    flowMaxAge: 10 * 60_000,
    sessionMaxAge: 30 * 24 * 60 * 60_000,
    challengeMaxAge: 3 * 60_000,
    freshMaxAge: 5 * 60_000,
  });
}

function validatedAndroidPasskeyOrigins(origins: readonly string[] = []): readonly string[] {
  if (new Set(origins).size !== origins.length || !origins.every(validAndroidPasskeyOrigin)) {
    throw new Error('auth_configuration_invalid');
  }

  return Object.freeze([...origins]);
}

function validAndroidPasskeyOrigin(origin: string): boolean {
  const prefix = 'android:apk-key-hash:';

  if (!origin.startsWith(prefix)) {
    return false;
  }

  const hash = origin.slice(prefix.length);
  const decoded = Buffer.from(hash, 'base64url');

  return decoded.length === 32 && decoded.toString('base64url') === hash;
}

function requiresSecureSessionCookie(origin: URL): boolean {
  const environment = process.env['NODE_ENV'];

  return !(
    (environment === 'development' || environment === 'test') &&
    origin.protocol === 'http:' &&
    isLocalAuthHost(origin.hostname)
  );
}

function isLocalAuthHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost');
}

function validOrigin(origin: URL, configured: string, rpId: string): boolean {
  const local = isLocalAuthHost(origin.hostname);
  const protocolAllowed = origin.protocol === 'https:' || (local && origin.protocol === 'http:');

  return (
    origin.origin === configured &&
    !origin.username &&
    !origin.password &&
    protocolAllowed &&
    Boolean(rpId) &&
    (local || rpId.includes('.')) &&
    (origin.hostname === rpId || origin.hostname.endsWith(`.${rpId}`))
  );
}

export function cookieScope(config: AuthConfig, origin = config.origin) {
  if (!config.destinations) {
    return { name: config.cookieName, secret: config.secret };
  }

  const surface = origin === config.destinations.vault ? 'vault' : 'auth';
  const name = origin === config.destinations.app ? 'app' : surface;

  return {
    name: `${requiresSecureSessionCookie(new URL(origin)) ? '__Host-' : ''}visomi.${name}`,
    secret: createHmac('sha256', config.secret).update('session-cookie\0').update(origin).digest('base64url'),
  };
}

export function sessionCookieOptions(config: AuthConfig, origin = config.origin) {
  return {
    httpOnly: true,
    secure: requiresSecureSessionCookie(new URL(origin)),
    sameSite: 'lax',
    path: '/',
    maxAge: config.sessionMaxAge,
  } as const;
}

export function clearSessionCookie(config: AuthConfig, response: Response) {
  const origin = response.locals?.['requestOrigin'] ?? config.origin;
  const { name } = cookieScope(config, origin);
  const { httpOnly, secure, sameSite, path } = sessionCookieOptions(config, origin);

  response.clearCookie(name, { httpOnly, secure, sameSite, path });
}
