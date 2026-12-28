import { expect, test } from './fixtures/http';

test(
  'mounts the API and public site with the host Helmet policy',
  { tag: ['@gateway', '@persistence-access'] },
  async ({ request }) => {
    const observed = expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);

    for (const [path, status, requestId] of [
      ['/api/', 200, observed],
      ['/api/missing', 404, observed],
      ['/en/', 200, observed],
      ['/es/', 200, observed],
      ['/api/auth/passkeys', 401, observed],
      ['/api/example/vault/policy', 401, undefined],
      ['/api/example/cloud/policy', 401, observed],
      ['/api/persistence/policy', 404, observed],
      ['/api/persistence/cloud-example/policy', 404, observed],
      ['/api/api/example/vault/policy', 404, observed],
    ] as const) {
      const response = await request.get(path);
      const headers = response.headers();

      expect(response.status()).toBe(status);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      expect(headers['cross-origin-opener-policy']).toBe('same-origin');
      expect(headers['content-security-policy']).toContain("script-src 'self'");
      expect(headers['content-security-policy']).not.toContain('unsafe-inline');
      expect(headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
      expect(headers['strict-transport-security']).toBeUndefined();
      expect(headers['x-powered-by']).toBeUndefined();
      expect(headers['x-request-id']).toEqual(requestId);
    }
  },
);
