import { afterEach, describe, expect, it, vi } from 'vitest';

import { authConfig, cookieScope, sessionCookieOptions } from './config';

const secret = 'synthetic-session-key-32-bytes-minimum';

afterEach(() => vi.unstubAllEnvs());

describe('trusted authentication configuration', () => {
  it.each([
    ['development', 'http://auth.stack.localhost:3307', false],
    ['test', 'http://localhost:3307', false],
    ['production', 'http://auth.stack.localhost:3307', true],
    ['development', 'http://127.0.0.1:3307', false],
    ['test', 'http://127.0.0.1:3307', false],
    ['production', 'http://127.0.0.1:3307', true],
    ['development', 'http://[::1]:3307', false],
    ['test', 'http://[::1]:3307', false],
    ['production', 'http://[::1]:3307', true],
    ['test', 'https://[::1]:3307', true],
    ['development', 'https://auth.example.test', true],
  ])('sets secure cookies for %s at %s to %s', (environment, origin, secure) => {
    vi.stubEnv('NODE_ENV', environment);
    const config = authConfig({ origin, rpId: new URL(origin).hostname, secret });

    expect(config.cookieName).toBe(secure ? '__Host-visomi.sid' : 'visomi.sid');
    expect(sessionCookieOptions(config)).toMatchObject({ secure, httpOnly: true, sameSite: 'lax', path: '/' });
  });

  it.each([
    { origin: 'http://example.test', rpId: 'example.test' },
    { origin: 'https://app.example.test/path', rpId: 'example.test' },
    { origin: 'https://app.example.test', rpId: 'other.test' },
    { origin: 'https://app.example.test', rpId: 'test' },
    { origin: 'invalid', rpId: 'localhost' },
  ])('rejects an unsafe origin or RP configuration %j', (input) => {
    expect(() => authConfig({ ...input, secret })).toThrow('auth_configuration_invalid');
  });

  it('rejects missing and weak session secrets without including the secret in errors', () => {
    expect(() => authConfig({ origin: 'http://localhost', rpId: 'localhost', secret: 'short' })).toThrow(
      'auth_configuration_invalid',
    );
  });
});

describe('Android passkey origins', () => {
  const input = { origin: 'https://auth.example.test', rpId: 'auth.example.test', secret };
  const prefix = 'android:apk-key-hash:';
  const hash = Buffer.alloc(32).toString('base64url');
  const origin = `${prefix}${hash}`;

  it('defaults to a frozen empty allowlist', () => {
    const { androidPasskeyOrigins } = authConfig(input);

    expect(androidPasskeyOrigins).toEqual([]);
    expect(Object.isFrozen(androidPasskeyOrigins)).toBe(true);
  });

  it('accepts distinct canonical origins and freezes a copy', () => {
    const configured = [origin, `${prefix}${Buffer.alloc(32, 255).toString('base64url')}`];
    const { androidPasskeyOrigins } = authConfig({ ...input, androidPasskeyOrigins: configured });

    expect(androidPasskeyOrigins).toEqual(configured);
    expect(androidPasskeyOrigins).not.toBe(configured);
    expect(Object.isFrozen(androidPasskeyOrigins)).toBe(true);
  });

  it.each([
    { name: 'duplicate', origins: [origin, origin] },
    { name: 'web origin', origins: [input.origin] },
    { name: 'wildcard', origins: ['*'] },
    { name: 'hash wildcard', origins: [`${prefix}*`] },
    { name: 'empty comma-separated entry', origins: [origin, ''] },
    { name: 'whitespace-only entry', origins: [' \t'] },
    { name: 'leading whitespace', origins: [` ${origin}`] },
    { name: 'trailing whitespace', origins: [`${origin}\n`] },
    { name: 'missing hash', origins: [prefix] },
    { name: 'short hash', origins: [`${prefix}${hash.slice(1)}`] },
    { name: 'long hash', origins: [`${origin}AA`] },
    { name: 'padded hash', origins: [`${origin}=`] },
    { name: 'standard base64 alphabet', origins: [`${prefix}+${hash.slice(1)}`] },
    { name: 'invalid hash character', origins: [`${prefix}.${hash.slice(1)}`] },
    { name: 'noncanonical final character', origins: [`${origin.slice(0, -1)}B`] },
  ])('rejects a $name with the generic startup error', ({ origins }) => {
    expect(() => authConfig({ ...input, androidPasskeyOrigins: origins })).toThrow(/^auth_configuration_invalid$/);
  });
});

it.each(['http', 'https'])('uses separate session-signing keys and cookie names on %s', (protocol) => {
  const origin = `${protocol}://auth.stack.localhost`;
  const app = `${protocol}://app.stack.localhost`;
  const vault = `${protocol}://vault.stack.localhost`;
  const split = authConfig({ origin, rpId: 'auth.stack.localhost', secret, destinations: { app, vault } });
  const cookies = [cookieScope(split), cookieScope(split, app), cookieScope(split, vault)];
  const prefix = protocol === 'https' ? '__Host-' : '';

  expect(cookies.map(({ name }) => name)).toEqual(
    ['auth', 'app', 'vault'].map((surface) => `${prefix}visomi.${surface}`),
  );
  expect(new Set(cookies.map(({ secret: key }) => key)).size).toBe(3);
  expect(cookies.every(({ secret: key }) => key !== secret)).toBe(true);
});

it('keeps a secure Lax session cookie for a cross-site top-level Google GET', () => {
  const config = authConfig({
    origin: 'https://stack.example.test',
    rpId: 'stack.example.test',
    secret: 'synthetic-session-secret-used-only-for-tests',
    singleOrigin: true,
    googleClientId: 'synthetic-client',
    googleClientSecret: 'synthetic-secret',
  });

  expect(sessionCookieOptions(config)).toMatchObject({
    sameSite: 'lax',
    secure: true,
    httpOnly: true,
    path: '/',
  });
});

it('exposes no Google client ID in single mode without the server secret', () => {
  const options = {
    origin: 'https://stack.example.test',
    rpId: 'stack.example.test',
    secret: 'synthetic-session-secret-used-only-for-tests',
    googleClientId: 'synthetic-client',
  };

  expect(authConfig({ ...options, singleOrigin: true }).googleClientId).toBeUndefined();
  expect(authConfig(options).googleClientId).toBe('synthetic-client');
});
