import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createNativeApiDocument, updateApiContract } from './api-contract';
import { vaultContracts } from './db/vault-contracts';

describe('native API contract', () => {
  it('publishes unique operations at their production mounts', () => {
    const document = createNativeApiDocument();
    const paths = document.paths!;

    expect(document.openapi).toBe('3.1.0');
    expect(document.servers).toEqual([{ url: '/api' }]);
    expect(paths['/auth/session'].get?.operationId).toBe('sessions_getSession');
    for (const operation of ['validate', 'authorize', 'exchange']) {
      expect(paths[`/auth/native/${operation}`].post?.operationId).toBe(`native_${operation}`);
      expect(paths[`/auth/native/${operation}`].post?.security).toEqual([
        { sessionCookie: [], csrf: [] },
        { localSessionCookie: [], csrf: [] },
      ]);
    }
    expect(paths['/auth/passkeys/vault-credentials'].get?.operationId).toBe('passkeys_vaultCredentialIds');
    expect(paths['/example/cloud/workspaces'].get?.operationId).toBe('cloud_example_persistence_example_workspaces');
    expect(paths['/example/cloud/sharing/join'].post?.operationId).toBe('cloud_redeem_share_link');
    expect(paths['/example/cloud/tenants/{tenantId}/scopes/{scopeId}/domains/{domain}/records'].get?.operationId).toBe(
      'cloud_example_persistence_records',
    );
    expect(paths['/example/vault/workspaces/setup'].post?.operationId).toBe('example_vault_start_setup');
    expect(paths['/example/vault/workspaces/{tenantId}/{scopeId}'].delete?.operationId).toBe('example_vault_delete');

    for (const { path, method, operationId } of Object.values(vaultContracts)) {
      const mounted = `/example/vault${path.replaceAll(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}')}`;

      expect(paths[mounted]?.[method]?.operationId, mounted).toBe(operationId);
    }

    const operations = Object.values(paths).flatMap((item) =>
      Object.values(item).map(({ operationId }) => operationId),
    );

    expect(operations).not.toContain(undefined);
    expect(new Set(operations).size).toBe(operations.length);
  });

  it('omits the observability, retention and harness-only vault routes', () => {
    const paths = Object.keys(createNativeApiDocument().paths!);

    expect(paths.filter((path) => path.startsWith('/admin/observability') || path.endsWith('/maintenance'))).toEqual(
      [],
    );
    expect(paths.filter((path) => path.startsWith('/example/vault/') && path.includes('/records'))).toEqual([]);
  });

  it('uses one VaultKeyDomain component for requests and responses', () => {
    const { components, ...document } = createNativeApiDocument();
    const keyDomainProperties = ['domain', 'generation', 'product', 'scope'];

    function expectNoInlineKeyDomain(value: unknown) {
      if (typeof value !== 'object' || value === null) {
        return;
      }

      if ('properties' in value && typeof value.properties === 'object' && value.properties !== null) {
        expect(Object.keys(value.properties).sort()).not.toEqual(keyDomainProperties);
      }

      Object.values(value).forEach(expectNoInlineKeyDomain);
    }

    expect(components?.schemas?.['VaultKeyDomain']).toMatchObject({ type: 'object' });
    expect(components?.schemas?.['VaultKeyDomainOutput']).toBeUndefined();
    expect(JSON.stringify(document)).toContain('"$ref":"#/components/schemas/VaultKeyDomain"');
    expectNoInlineKeyDomain(document);
  });

  it('generates deterministic bytes and checks drift without writing to the file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'api-contract-'));
    const path = join(directory, 'openapi.json');
    const regenerate = 'pnpm nx run web-api:api-contract-generate';

    try {
      expect(() => updateApiContract(path, true)).toThrow(regenerate);
      expect(existsSync(path)).toBe(false);

      updateApiContract(path, false);

      const expected = readFileSync(path, 'utf8');

      expect(JSON.parse(expected)).toHaveProperty(
        [
          'paths',
          '/example/cloud/policy',
          'get',
          'responses',
          '200',
          'content',
          'application/json',
          'schema',
          'properties',
          'policy',
          'properties',
          'version',
        ],
        { const: 1, type: 'integer' },
      );
      expect(updateApiContract(path, true)).toBeUndefined();

      const drifted = `${expected}\n`;

      writeFileSync(path, drifted);

      expect(() => updateApiContract(path, true)).toThrow(regenerate);
      expect(readFileSync(path, 'utf8')).toBe(drifted);

      updateApiContract(path, false);
      expect(readFileSync(path, 'utf8')).toBe(expected);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
