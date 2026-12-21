import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import http from 'node:http';

import brand from '../../assets/brand/public.json' with { type: 'json' };

const [site, auth, app, vault] = process.argv.slice(2, 6).map((origin) => new URL(origin));
const endpoint = process.argv[6];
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

for (const origin of [site, auth, app, vault]) {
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
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  const html = await response.text();

  assert.ok(html.includes(`<html lang="${locale}"`));
  assert.ok(html.includes(`href="${app.origin}/${locale}/"`));
  const stylesheet = html.match(/href="([^"]+\.css)"/);

  assert.ok(stylesheet, 'Compiled stylesheet must be linked');
  const asset = await request(site, new URL(stylesheet[1], new URL(path, site)));

  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type'), /text\/css/);
}

for (const locale of ['en', 'es']) {
  for (const [origin, home] of [
    [app, 'home'],
    [auth, 'sign-in'],
  ]) {
    const entry = await request(origin, `/${locale}/`);

    assert.equal(entry.status, 302);
    assert.equal(new URL(entry.headers.get('location'), origin).href, new URL(`/${locale}/${home}`, origin).href);
  }

  for (const [origin, oldPath, target] of [
    [site, 'auth/sign-in', `${auth.origin}/${locale}/sign-in`],
    [app, 'home', `/${locale}/home`],
    [auth, 'auth/sign-in', `/${locale}/sign-in`],
    [vault, 'db-example/vault', `/${locale}/`],
    [vault, 'vault/unlock', `/${locale}/unlock`],
  ]) {
    const query = '?returnTo=%2Fapp%2Fen%2Fhome';
    const legacy = await request(origin, `/app/${locale}/${oldPath}${query}`);

    assert.equal(legacy.status, 301);
    assert.equal(legacy.headers.get('location'), target + query);
  }

  for (const [origin, path, status] of [
    [auth, `/${locale}/sign-in`, 200],
    [app, `/${locale}/foundations`, 200],
    // The vault's application routes require a session. Its localized error page still renders through Angular.
    [vault, `/${locale}/vault/missing`, 404],
  ]) {
    const response = await request(origin, path);
    const html = await response.text();
    const csp = response.headers.get('content-security-policy');

    assert.equal(response.status, status, `Angular document on ${origin.hostname}`);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.ok(html.includes('<app-root'));
    assert.ok(!html.includes('__VISOMI_CSP_NONCE__'));
    const nonce = html.match(/ngcspnonce="([^"]+)"/i)?.[1];

    assert.ok(nonce);
    assert.ok(csp.includes(`'nonce-${nonce}'`));
    assert.ok(csp.includes("default-src 'none'"));
    assert.equal(csp.includes("'wasm-unsafe-eval'"), origin === vault);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const stylesheet = html.match(/href="([^"]+\.css)"/);

    assert.ok(stylesheet);
    assert.ok(!html.includes('<base '));
    const stylesheetUrl = new URL(stylesheet[1], new URL(path, origin));

    assert.ok(stylesheetUrl.pathname.startsWith(`/${locale}/`));
    const asset = await request(origin, stylesheetUrl);

    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), /text\/css/);
  }
}

for (const [origin, path, otherOrigin] of [
  [auth, '/api/auth/providers', vault],
  [app, '/api/auth/sessions', auth],
  [vault, '/api/auth/passkeys/vault-credentials', app],
]) {
  const api = await request(origin, path);
  const rejected = await request(otherOrigin, path);

  if (endpoint) {
    assert.equal(api.status, 503);
    const apiBody = await api.json();

    assert.deepEqual(apiBody, { error: 'authentication_unavailable' });
  } else {
    assert.equal(api.status, origin === auth ? 200 : 401);
  }

  assert.equal(rejected.status, 404);
  const rejectedBody = await rejected.json();

  assert.deepEqual(rejectedBody, { error: 'not_found' });
}

for (const path of ['/api/', '/api/auth/session', '/api/missing']) {
  const missingApi = await request(site, path);

  assert.equal(missingApi.status, 404);
  const missingApiBody = await missingApi.json();

  assert.deepEqual(missingApiBody, { error: 'not_found' });
}

const missingApplication = await request(app, '/en/missing');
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

console.log('Gateway, localized Angular and Astro SSR, static assets, and route boundaries verified.');
