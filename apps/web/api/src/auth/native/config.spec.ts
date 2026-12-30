import { describe, expect, it } from 'vitest';

import { authConfig } from '../shared/config';

import { loopbackReturn, nativeAppFor, nativeAssociations, parseNativeApps } from './config';

const origin = 'https://auth.example.test';
const app = {
  id: 'desktop',
  name: 'Example Desktop',
  returnUrls: [loopbackReturn, `${origin}/auth/return`, 'dev.example.desktop:/auth/return'],
};

describe('native app registrations', () => {
  it.each([undefined, '  ', '[]'])('defaults to disabled for %s', (value) => {
    expect(parseNativeApps(value)).toEqual([]);
  });

  it.each(['not JSON', 'null', '{}', JSON.stringify([app, app]), JSON.stringify([{ ...app, id: '!' }])])(
    'reports a controlled startup failure for invalid registrations',
    (nativeApps) => {
      expect(() =>
        authConfig({
          origin,
          rpId: 'auth.example.test',
          secret: 'synthetic-session-secret-32-bytes',
          nativeAppsJson: nativeApps,
        }),
      ).toThrow('auth_configuration_invalid');
    },
  );

  it.each([
    'not-a-url',
    'https:auth.example.test/auth/return',
    'http://example.test/auth/return',
    'http://127.0.0.1:4580/auth/return',
    'http://localhost/auth/return',
    'javascript:alert(1)',
    'data:text/plain,a',
    'file:///auth/return',
    'desktop:/auth/return',
    'dev.example.desktop://other/auth/return',
    `${origin}/auth/return#`,
    `${origin}/auth/return `,
    'https://user@auth.example.test/auth/return',
    'https://:password@auth.example.test/auth/return',
  ])('rejects unsafe return URLs', (value) => {
    expect(() => parseNativeApps(JSON.stringify([{ ...app, returnUrls: [value] }]))).toThrow(
      'auth_configuration_invalid',
    );
  });

  it('compares return URLs exactly except for a port on the designated loopback path', () => {
    const registrations = parseNativeApps(
      JSON.stringify([app, { ...app, id: 'other', returnUrls: [app.returnUrls[1]] }]),
    );

    for (const url of [...app.returnUrls, 'http://127.0.0.1:49000/auth/return']) {
      expect(nativeAppFor(registrations, app.id, url)).toEqual(app);
    }

    for (const url of [
      'http://127.0.0.1:99999/auth/return',
      'http://127.0.0.1:49000/auth/return?',
      'http://127.0.0.1:49000/auth/return/',
      'http://localhost:49000/auth/return',
      'https://AUTH.example.test/auth/return',
      'dev.example.desktop:/auth/return?other=1',
    ]) {
      expect(nativeAppFor(registrations, app.id, url)).toBeUndefined();
    }

    expect(nativeAppFor(registrations, 'other', 'http://127.0.0.1:49000/auth/return')).toBeUndefined();
  });

  it('publishes both Android relations and only exact same-origin Apple return paths', () => {
    const fingerprint = Array<string>(32).fill('ab').join(':');
    const registrations = parseNativeApps(
      JSON.stringify([
        app,
        {
          ...app,
          id: 'mobile',
          returnUrls: [
            `${origin}/auth/return?fixed=1`,
            `${origin}/auth/return`,
            `${origin}/auth/*`,
            'https://elsewhere.test/callback',
          ],
          android: { package: 'dev.example.desktop', sha256: [fingerprint] },
          apple: { appId: '1234567890.dev.example.desktop' },
        },
        { ...app, id: 'apple-only', returnUrls: [loopbackReturn], apple: { appId: '1234567890.dev.example.other' } },
      ]),
    );

    expect(nativeAssociations([app], origin)).toEqual({ android: undefined, apple: undefined });
    expect(nativeAssociations(registrations, origin)).toEqual({
      android: [
        {
          relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
          target: {
            namespace: 'android_app',
            package_name: 'dev.example.desktop',
            sha256_cert_fingerprints: [fingerprint.toUpperCase()],
          },
        },
      ],
      apple: {
        webcredentials: { apps: ['1234567890.dev.example.desktop', '1234567890.dev.example.other'] },
        applinks: { details: [{ appIDs: ['1234567890.dev.example.desktop'], components: [{ '/': '/auth/return' }] }] },
      },
    });
  });
});
