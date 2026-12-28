import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { parseArgs } from 'node:util';

import brand from '../../assets/brand/public.json' with { type: 'json' };

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    endpoint: { type: 'string' },
    mode: { type: 'string', default: 'split' },
  },
});
const single = values.mode === 'single';
const validOrigins = single
  ? positionals.length <= 4
  : values.mode === 'split' && positionals.length === 4 && positionals.every(Boolean);

assert.ok(
  positionals[0] && validOrigins,
  'Usage: smoke.mjs [--mode single|split] [--endpoint URL] SITE [AUTH APP VAULT]',
);

const [site, auth, app, vault] = positionals.map((origin) => (origin ? new URL(origin) : undefined));
const endpoint = values.endpoint;
const request = (origin, path, method = 'GET') => {
  const url = new URL(path, origin);
  const signal = AbortSignal.timeout(10000);

  assert.equal(url.origin, origin.origin);

  if (!endpoint) {
    return fetch(url, { method, redirect: 'manual', signal });
  }

  // The loopback listener is behind TLS ingress in production. Send the same
  // public authority and scheme to the container without resolving public DNS.
  return new Promise((resolve, reject) => {
    http
      .request(
        new URL(url.pathname + url.search, endpoint),
        {
          method,
          signal,
          headers: { host: url.host, 'x-forwarded-host': url.host, 'x-forwarded-proto': 'https' },
        },
        async (response) => {
          try {
            const chunks = [];

            for await (const chunk of response) {
              chunks.push(chunk);
            }

            resolve(
              new Response(chunks.length ? Buffer.concat(chunks) : null, {
                status: response.statusCode,
                headers: response.headers,
              }),
            );
          } catch (error) {
            reject(error);
          }
        },
      )
      .on('error', reject)
      .end();
  });
};

for (const origin of [site, ...[auth, app, vault].filter(Boolean)]) {
  const health = await request(origin, '/healthz');

  assert.equal(health.status, 200, `Health probe for ${origin.hostname}`);
}

const redirect = await request(site, '/');

assert.equal(redirect.status, 302);
assert.equal(new URL(redirect.headers.get('location'), site).href, new URL('/en/', site).href);

for (const locale of ['en', 'es']) {
  const path = `/${locale}/`;
  const response = await request(site, path);

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const csp = response.headers.get('content-security-policy');

  assert.match(csp, /script-src 'self'/);

  if (single) {
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /font-src 'self'(?:;|$)/);
    assert.doesNotMatch(csp, /https?:|wasm-unsafe-eval/);
  }

  const html = await response.text();

  assert.ok(html.includes(`<html lang="${locale}"`));
  const appEntry = single ? `/app/${locale}/` : `${app.origin}/${locale}/`;

  assert.ok(html.includes(`href="${appEntry}"`));
  const stylesheet = html.match(/href="([^"]+\.css)"/);

  assert.ok(stylesheet, 'Compiled stylesheet must be linked');
  const asset = await request(site, new URL(stylesheet[1], new URL(path, site)));

  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /text\/css/);
}

async function expectRedirect(origin, path, target, method = 'GET') {
  const response = await request(origin, path, method);

  assert.equal(response.status, 302, `Redirect for ${origin.hostname}${path}`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('location'), target);

  return response;
}

async function angularDocument(origin, path, assetPrefix, status, wasm) {
  const response = await request(origin, path);
  const html = await response.text();
  const csp = response.headers.get('content-security-policy');

  assert.equal(response.status, status, `Angular document on ${origin.hostname}${path}`);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.ok(html.includes('<app-root'));
  assert.ok(!html.includes('__VISOMI_CSP_NONCE__'));
  const nonce = html.match(/ngcspnonce="([^"]+)"/i)?.[1];

  assert.ok(nonce);
  assert.ok(csp.includes(`'nonce-${nonce}'`));
  assert.ok(csp.includes("default-src 'none'"));
  assert.equal(csp.includes("'wasm-unsafe-eval'"), wasm);

  if (single) {
    assert.doesNotMatch(csp, /https?:/);
  }

  assert.equal(response.headers.get('cache-control'), 'no-store');
  const stylesheet = html.match(/href="([^"]+\.css)"/);

  assert.ok(stylesheet);
  assert.ok(!html.includes('<base '));
  const stylesheetUrl = new URL(stylesheet[1], new URL(path, origin));

  assert.ok(stylesheetUrl.pathname.startsWith(assetPrefix));
  const asset = await request(origin, stylesheetUrl);

  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /text\/css/);
}

async function expectApi(origin, path, status, error, method = 'GET') {
  const response = await request(origin, path, method);

  assert.equal(response.status, status, `API request for ${origin.hostname}${path}`);

  if (!error) {
    return;
  }

  const body = await response.json();

  assert.deepEqual(body, { error });
}

async function checkApplicationApis() {
  for (const [origin, path, otherOrigin, publicStatus] of [
    [auth, '/api/auth/providers', vault, 200],
    [app, '/api/auth/sessions', auth, 401],
    [vault, '/api/auth/passkeys/vault-credentials', app, 401],
  ]) {
    await expectApi(
      single ? site : origin,
      path,
      endpoint ? 503 : publicStatus,
      endpoint && 'authentication_unavailable',
    );

    if (!single) {
      await expectApi(otherOrigin, path, 404, 'not_found');
    }
  }
}

async function checkSplit(locale, query) {
  for (const [origin, home] of [
    [app, 'home'],
    [auth, 'sign-in'],
  ]) {
    await expectRedirect(origin, `/${locale}/`, `/${locale}/${home}`);
  }

  for (const [origin, oldPath, target] of [
    [site, 'auth/sign-in', `${auth.origin}/${locale}/sign-in`],
    [site, 'vault/unlock', `${vault.origin}/${locale}/unlock`],
    [app, 'home', `/${locale}/home`],
    [auth, 'auth/sign-in', `/${locale}/sign-in`],
    [vault, 'db-example/vault', `/${locale}/`],
    [vault, 'vault/unlock', `/${locale}/unlock`],
  ]) {
    await expectRedirect(origin, `/app/${locale}/${oldPath}${query}`, target + query);
  }

  await angularDocument(auth, `/${locale}/sign-in`, `/${locale}/`, 200, false);

  await angularDocument(app, `/${locale}/foundations`, `/${locale}/`, 200, false);

  // The localized error page still renders through the vault's Angular build.
  await angularDocument(vault, `/${locale}/vault/missing`, `/${locale}/`, 404, true);
}

async function checkSingle(locale, query) {
  const mount = `/app/${locale}/`;

  await expectRedirect(site, mount, `${mount}home`);

  await expectRedirect(site, `${mount}sign-in${query}`, `${mount}auth/sign-in${query}`);

  await expectRedirect(site, `${mount}db-example/vault${query}`, `${mount}vault${query}`);

  await angularDocument(site, `${mount}auth/sign-in`, mount, 200, true);

  await angularDocument(site, `${mount}foundations`, mount, 200, true);

  const vaultEntry = await request(site, `${mount}vault`);

  assert.equal(vaultEntry.status, 302);
  assert.equal(vaultEntry.headers.get('cache-control'), 'no-store');
  assert.equal(new URL(vaultEntry.headers.get('location'), site).pathname, `${mount}auth/sign-in`);

  for (const [origin, oldPath, target] of [
    [auth, `/${locale}/sign-in`, 'auth/sign-in'],
    [app, `/app/${locale}/home`, 'home'],
    [vault, `/${locale}/unlock`, 'vault/unlock'],
  ]) {
    if (origin) {
      const moved = `/moved/${locale}/${target}${query}`;

      for (const method of ['GET', 'HEAD']) {
        await expectRedirect(origin, oldPath + query, site.origin + moved, method);

        const hop = await expectRedirect(site, moved, mount + target + query, method);

        assert.equal(hop.headers.get('clear-site-data'), '"cache"');
      }

      await expectApi(origin, oldPath, 404, 'not_found', 'POST');

      await expectApi(origin, `/${locale}/main.js`, 404, 'not_found');

      await expectApi(origin, '/api/auth/session', 404, 'not_found');
    }
  }
}

for (const locale of ['en', 'es']) {
  const query = '?fixture=synthetic';

  if (single) {
    await checkSingle(locale, query);
  } else {
    await checkSplit(locale, query);
  }
}

await checkApplicationApis();

await expectApi(site, '/api/missing', 404, 'not_found');

if (single) {
  await expectApi(site, '/api/', 200);

  await expectApi(site, '/api/auth/google/complete', 404, 'not_found', 'POST');
} else {
  await expectApi(site, '/api/', 404, 'not_found');

  await expectApi(site, '/api/auth/session', 404, 'not_found');

  await expectApi(auth, '/api/auth/google/callback', 404, 'not_found');
}

const missingApplication = await request(single ? site : app, single ? '/app/en/missing' : '/en/missing');
const missingApplicationHtml = await missingApplication.text();

assert.equal(missingApplication.status, 404);
assert.match(missingApplication.headers.get('content-type'), /text\/html/);
assert.ok(missingApplicationHtml.includes('<app-root'));
assert.ok(missingApplicationHtml.includes('Page not found'));

for (const file of brand.files) {
  const path = `/static/brand/${file}`;
  const response = await request(site, path);
  const body = await response.arrayBuffer();
  const bytes = Buffer.from(body);
  const expected = await readFile(new URL(`../../assets/brand/${file}`, import.meta.url));

  assert.equal(response.status, 200);
  let contentType = /application\/(?:x-pem-file|x-x509-ca-cert|octet-stream)/;

  if (file.endsWith('.png')) {
    contentType = /image\/png/;
  } else if (file.endsWith('.svg')) {
    contentType = /image\/svg\+xml/;
  }

  assert.match(response.headers.get('content-type'), contentType);
  assert.match(response.headers.get('cache-control'), /max-age=31536000/);
  assert.match(response.headers.get('cache-control'), /immutable/);
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.ok(bytes.equals(expected), 'The published asset must match the versioned source');
  const head = await request(site, path, 'HEAD');

  assert.equal(head.status, 200);
  const headBody = await head.arrayBuffer();

  assert.equal(headBody.byteLength, 0);
}

for (const path of [
  '/static',
  '/static/brand/',
  '/static/missing.png',
  '/static/.env',
  '/static/%2e%2e%2fpackage.json',
  '/STATIC/missing.png',
]) {
  const response = await request(site, path);

  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  const body = await response.json();

  assert.deepEqual(body, { error: 'not_found' });
}

const malformedStatic = await request(site, '/static/%zz');
const malformedBody = await malformedStatic.json();

assert.equal(malformedStatic.status, 400);
assert.equal(malformedStatic.headers.get('cache-control'), 'no-store');
assert.deepEqual(malformedBody, { error: 'request_invalid' });

console.log(`Gateway (${values.mode}), localized Angular and Astro SSR, static assets, and route boundaries verified.`);
