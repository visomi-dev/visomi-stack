import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { request } from 'node:http';

import { startHttpChild } from '@visomi-stack/dev-testing';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../../../..');
const entry = resolve(root, 'dist/apps/web/gateway/main.js');
const split = {
  SITE_ORIGIN: 'http://site.stack.localhost',
  AUTH_ORIGIN: 'http://auth.stack.localhost',
  APP_ORIGIN: 'http://app.stack.localhost',
  VAULT_ORIGIN: 'http://vault.stack.localhost',
};

async function get(origin: string, host: string, path: string) {
  return new Promise<{ status?: number; headers: Headers; body: string }>((done, reject) => {
    const outgoing = request(
      origin + path,
      {
        headers: { host, accept: 'text/html' },
        signal: AbortSignal.timeout(5000),
      },
      (response) => {
        response.setEncoding('utf8');
        const headers = new Headers();
        let body = '';

        for (const [name, values] of Object.entries(response.headersDistinct)) {
          values?.forEach((value) => headers.append(name, value));
        }

        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('error', reject);
        response.on('end', () => done({ status: response.statusCode, headers, body }));
      },
    );

    outgoing.on('error', reject);
    outgoing.end();
  });
}

describe('compiled gateway domain modes without dependencies', () => {
  it.each(['single', 'split'] as const)('serves real Astro and localized Angular output in %s mode', async (mode) => {
    const single = mode === 'single';
    const child = await startHttpChild([entry], {
      cwd: root,
      env: {
        NODE_ENV: 'test',
        ...(single ? { SITE_ORIGIN: 'http://stack.localhost', REDIRECT_AUTH_ORIGIN: split.AUTH_ORIGIN } : split),
      },
    });

    try {
      const siteHost = single ? 'stack.localhost' : 'site.stack.localhost';
      const site = await get(child.origin, siteHost, '/es/');
      const app = await get(
        child.origin,
        single ? siteHost : 'app.stack.localhost',
        single ? '/app/es/foundations' : '/es/foundations',
      );

      expect(site.status).toBe(200);
      expect(site.headers.get('content-security-policy')).toContain(
        single ? "font-src 'self'" : "font-src 'self' https: data:",
      );
      expect(site.body).toContain(single ? 'href="/app/es/"' : 'href="http://app.stack.localhost/es/"');
      expect(app.status).toBe(200);
      expect(app.body).toContain('<html lang="es"');
      expect(app.body).not.toMatch(/<base\b/i);
      const asset = app.body.match(/href="([^"]+\.css)"/)?.[1];

      expect(asset).toMatch(single ? /^\/app\/es\// : /^\/es\//);
      const stylesheet = await get(child.origin, single ? siteHost : 'app.stack.localhost', asset!);

      expect(stylesheet.status).toBe(200);
      expect(app.headers.get('content-security-policy')?.includes('wasm-unsafe-eval')).toBe(single);

      if (single) {
        const signin = await get(child.origin, siteHost, '/app/es/auth/sign-in');
        const vault = await get(child.origin, siteHost, '/app/es/vault');
        const entryPage = await get(child.origin, siteHost, '/app/es/');

        expect(signin.status).toBe(200);
        expect(signin.body).toContain('href="/app/es/auth/sign-up"');
        expect(signin.headers.get('content-security-policy')).not.toContain('https:');
        expect(vault.headers.get('location')).toMatch(/^\/app\/es\/auth\/sign-in(?:\?|$)/);
        expect(entryPage.headers.get('location')).toBe('/app/es/home');
        const home = await get(child.origin, siteHost, '/app/es/home');

        expect(home.headers.get('location')).toMatch(/^\/app\/es\/auth\/sign-in(?:\?|$)/);

        const flat = await get(child.origin, siteHost, '/app/es/sign-in');
        const retired = await get(child.origin, new URL(split.AUTH_ORIGIN).host, '/app/es/auth/sign-in?sample=test');
        const moved = new URL(retired.headers.get('location')!);
        const migrated = await get(child.origin, moved.host, moved.pathname + moved.search);

        expect(flat.status).toBe(302);
        expect(flat.headers.get('cache-control')).toBe('no-store');
        expect(flat.headers.get('location')).toBe('/app/es/auth/sign-in');
        expect(retired.status).toBe(302);
        expect(retired.headers.get('cache-control')).toBe('no-store');
        expect(moved.href).toBe('http://stack.localhost/moved/es/auth/sign-in?sample=test');
        expect(migrated.status).toBe(302);
        expect(migrated.headers.get('cache-control')).toBe('no-store');
        expect(migrated.headers.get('clear-site-data')).toBe('"cache"');
        expect(migrated.headers.get('location')).toBe('/app/es/auth/sign-in?sample=test');
      } else {
        const redirected = await get(child.origin, siteHost, '/app/es/vault/unlock?sample=synthetic');

        expect(redirected.status).toBe(302);
        expect(redirected.headers.get('cache-control')).toBe('no-store');
        expect(redirected.headers.get('location')).toBe('http://vault.stack.localhost/es/unlock?sample=synthetic');
      }
    } finally {
      await child.cleanup();
    }
  });

  it('refuses a partial split configuration before listening', async () => {
    await expect(
      promisify(execFile)(process.execPath, [entry], {
        cwd: root,
        env: { NODE_ENV: 'test', SITE_ORIGIN: split.SITE_ORIGIN, AUTH_ORIGIN: split.AUTH_ORIGIN },
        timeout: 5000,
      }),
    ).rejects.toMatchObject({ code: 1, stdout: expect.stringContaining('gateway_configuration_invalid') });
  });
});
