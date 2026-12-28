import type { Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { securityHeaders } from './security-headers';

function headers(
  production?: boolean,
  nonce = false,
  google = false,
  wasm = false,
  policy?: { isolated?: boolean; singleOrigin?: boolean },
) {
  const values = new Map<string, string>();
  const response = {
    locals: {} as Record<string, string>,
    setHeader: (name: string, value: string) => values.set(name.toLowerCase(), value),
    removeHeader: vi.fn(),
  };
  const next = vi.fn();

  securityHeaders({ production, nonce, google, wasm, ...policy })({} as Request, response as unknown as Response, next);

  return { values, next, response };
}

function cspDirectives(values: Map<string, string>) {
  return new Map(
    values
      .get('content-security-policy')!
      .split(';')
      .map((directive) => {
        const [name, ...sources] = directive.trim().split(/\s+/);

        return [name, sources] as const;
      }),
  );
}

afterEach(() => vi.unstubAllEnvs());

describe('shared Helmet policy', () => {
  it('permits the configured Google integration while retaining nonce and attribute protections', () => {
    const { values, response } = headers(false, true, true);
    const csp = cspDirectives(values);
    const nonce = `'nonce-${response.locals['cspNonce']}'`;

    expect(csp.get('script-src')).toEqual(["'self'", nonce, 'https://accounts.google.com/gsi/client']);
    expect(csp.get('style-src')).toEqual(["'self'", nonce, 'https://accounts.google.com/gsi/style']);
    expect(csp.get('connect-src')).toEqual(["'self'", 'https://accounts.google.com/gsi/']);
    expect(csp.get('frame-src')).toEqual(["'self'", 'https://accounts.google.com/gsi/']);
    expect(csp.get('script-src-attr')).toEqual(["'none'"]);
    expect([...csp.values()].flat()).not.toContain("'unsafe-inline'");
    expect(values.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups');
    expect(values.get('referrer-policy')).toBe('strict-origin');
  });
  it('applies browser isolation and content protections without legacy product permissions', () => {
    const { values, next, response } = headers(false);
    const csp = values.get('content-security-policy');

    expect(values.get('x-content-type-options')).toBe('nosniff');
    expect(values.get('referrer-policy')).toBe('no-referrer');
    expect(values.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(cspDirectives(values).get('script-src')).toEqual(["'self'"]);
    expect(response.removeHeader).toHaveBeenCalledWith('X-Powered-By');
    expect(next).toHaveBeenCalledExactlyOnceWith();
  });

  it('allows local HTTP without setting persistent HTTPS policy', () => {
    const { values } = headers(false);

    expect(values.has('strict-transport-security')).toBe(false);
    expect(values.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
  });

  it('enables production HTTPS policy for the current host', () => {
    const { values } = headers(true);

    expect(values.get('strict-transport-security')).toBe('max-age=31536000');
    expect(values.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });

  it('chooses defaults at composition time and permits an explicit owner override', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(headers().values.has('strict-transport-security')).toBe(true);
    expect(headers(false).values.has('strict-transport-security')).toBe(false);
    vi.stubEnv('NODE_ENV', 'test');
    expect(headers().values.has('strict-transport-security')).toBe(false);
  });
  it('uses an unpredictable per-response nonce for scripts and styles without weakening attribute policy', () => {
    const first = headers(false, true);
    const second = headers(false, true);
    const nonce = first.response.locals['cspNonce'];
    const csp = first.values.get('content-security-policy');

    expect(nonce).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(second.response.locals['cspNonce']).not.toBe(nonce);
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(csp).toContain(`style-src 'self' 'nonce-${nonce}'`);
    expect(csp).toContain("script-src-attr 'none'");
    expect(csp).not.toContain('unsafe-inline');
  });
});

it('permits WebAssembly only for the opted-in application while still rejecting JavaScript eval and inline handlers', () => {
  const enabled = headers(false, true, false, true).values.get('content-security-policy')!;
  const defaults = headers(false).values.get('content-security-policy')!;

  expect(enabled).toContain("'wasm-unsafe-eval'");
  expect(enabled).not.toContain("'unsafe-eval'");
  expect(enabled).not.toContain("'unsafe-inline'");
  expect(enabled).toContain("script-src-attr 'none'");
  expect(defaults).not.toContain('wasm-unsafe-eval');
});

it.each([
  { google: true, wasm: false },
  { google: false, wasm: false },
  { google: false, wasm: true },
])('uses a closed document policy for $google $wasm', ({ google, wasm }) => {
  const { values, response } = headers(false, true, google, wasm, { isolated: true });
  const csp = cspDirectives(values);
  const nonce = `'nonce-${response.locals['cspNonce']}'`;

  for (const name of ['default-src', 'base-uri', 'frame-ancestors', 'object-src']) {
    expect(csp.get(name)).toEqual(["'none'"]);
  }

  expect(csp.get('script-src')).toEqual([
    "'self'",
    nonce,
    ...(wasm ? ["'wasm-unsafe-eval'"] : []),
    ...(google ? ['https://accounts.google.com/gsi/client'] : []),
  ]);
  expect(csp.get('style-src')).toEqual(["'self'", nonce, ...(google ? ['https://accounts.google.com/gsi/style'] : [])]);
  expect(csp.get('connect-src')).toEqual(["'self'", ...(google ? ['https://accounts.google.com/gsi/'] : [])]);
  expect(csp.get('frame-src')).toEqual(google ? ["'self'", 'https://accounts.google.com/gsi/'] : ["'none'"]);
  expect([...csp.values()].flat()).not.toContain("'unsafe-inline'");
});

it('rejects third-party Google sources on a single origin', () => {
  expect(() => securityHeaders({ singleOrigin: true, google: true })).toThrow('split mode');
});

it('uses first-party directives on a single origin without an explicit isolation override', () => {
  const { values } = headers(false, false, false, false, { singleOrigin: true });

  expect(cspDirectives(values).get('font-src')).toEqual(["'self'"]);
});
