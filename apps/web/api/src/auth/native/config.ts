import { z } from 'zod';

export const nativeAppIdPattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const loopbackReturn = 'http://127.0.0.1/auth/return';

const nativeApps = z
  .array(
    z.strictObject({
      id: z.string().regex(nativeAppIdPattern),
      name: z.string().trim().min(1).max(80),
      returnUrls: z.array(z.string().max(2048).refine(validReturnUrl)).min(1),
      android: z
        .strictObject({
          package: z.string().regex(/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*)+$/),
          sha256: z.array(z.string().regex(/^[\da-f]{2}(?::[\da-f]{2}){31}$/i)).min(1),
        })
        .optional(),
      apple: z
        .strictObject({ appId: z.string().regex(/^[A-Z0-9]{10}\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/) })
        .optional(),
    }),
  )
  .refine((apps) => new Set(apps.map(({ id }) => id)).size === apps.length);

export type NativeApp = z.output<typeof nativeApps>[number];

export function parseNativeApps(value?: string): NativeApp[] {
  if (!value?.trim()) {
    return [];
  }

  try {
    return nativeApps.parse(JSON.parse(value));
  } catch {
    throw new Error('auth_configuration_invalid');
  }
}

function validReturnUrl(value: string): boolean {
  if (value === loopbackReturn) {
    return true;
  }

  const url = URL.canParse(value) ? new URL(value) : undefined;

  return Boolean(
    url &&
    !/[\s\\#]/.test(value) &&
    !url.username &&
    !url.password &&
    (/^https:\/\/[^/@?]+(?=[/?]|$)/.test(value) || /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+:\/(?!\/)/.test(value)),
  );
}

export function nativeAppFor(apps: readonly NativeApp[], id: string, redirect: string): NativeApp | undefined {
  const app = apps.find((candidate) => candidate.id === id);

  if (!app) {
    return undefined;
  }

  const loopback = /^http:\/\/127\.0\.0\.1:\d{1,5}\/auth\/return$/.test(redirect) && URL.canParse(redirect);

  return app.returnUrls.includes(redirect) || (loopback && app.returnUrls.includes(loopbackReturn)) ? app : undefined;
}

export function nativeAssociations(apps: readonly NativeApp[], origin: string) {
  const assetLinks = apps.flatMap(({ android }) =>
    android
      ? [
          {
            relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
            target: {
              namespace: 'android_app',
              package_name: android.package,
              sha256_cert_fingerprints: android.sha256.map((value) => value.toUpperCase()),
            },
          },
        ]
      : [],
  );
  const appleApps = apps.flatMap(({ apple }) => (apple ? [apple.appId] : []));
  const details = apps.flatMap(({ apple, returnUrls }) => {
    if (!apple) {
      return [];
    }

    const paths = new Set(
      returnUrls
        .map((value) => new URL(value))
        .filter((url) => url.origin === origin)
        .map((url) => url.pathname),
    );
    // Apple interprets these characters as wildcards in path rules.
    const components = [...paths].filter((path) => !/[*?]|%2a|%3f/i.test(path)).map((path) => ({ '/': path }));

    return components.length ? [{ appIDs: [apple.appId], components }] : [];
  });

  return {
    android: assetLinks.length ? assetLinks : undefined,
    apple: appleApps.length ? { webcredentials: { apps: appleApps }, applinks: { details } } : undefined,
  };
}
