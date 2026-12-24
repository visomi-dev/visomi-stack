import { createHash } from 'node:crypto';

import { operationWindowMs, parseProductPolicy, retentionDayMs, syntheticHybridPolicy } from '@visomi-stack/shared-db';
import { assert, describe, expect, it } from 'vitest';

import { cloudExamplePolicy } from './cloud-example';
import { persistenceExample, validatePersistenceComposition } from './composition';
import { opaqueRetentionCutoff } from './sync-state';

describe('explicit product adapter composition', () => {
  it('preserves the 30-day Vault window and existing example workspace policy hashes', () => {
    const vault = validatePersistenceComposition(syntheticHybridPolicy);
    const cloud = validatePersistenceComposition(cloudExamplePolicy);
    const vaultDomain = vault.domains.find(({ domain }) => domain === 'private-resources');
    const now = Date.UTC(2026, 11, 24);
    const windowMs = 30 * retentionDayMs;

    assert(vaultDomain?.readers === 'client-keys-only');
    expect.soft(opaqueRetentionCutoff(vaultDomain, now).getTime()).toBe(now - windowMs);
    expect.soft(operationWindowMs(vaultDomain)).toBe(windowMs);

    // A changed hash means Access rejects existing workspaces with policy_migration_required.
    const hashes = [vault, cloud].map((policy) =>
      createHash('sha256')
        .update(JSON.stringify(parseProductPolicy(policy)))
        .digest('hex'),
    );

    expect(hashes).toEqual([
      'd999a2a47fca5e3a9bd2b7c39bb7a3e84cccd73b8250d8b9aa45b2d3852c4f0d',
      'a16bea089bca56000be1c0c5bddbdf445d46fb146efb29ffdc29a0902371fd24',
    ]);
  });

  it('supports the synthetic hybrid and local-only client domains without enabling server readers', () => {
    expect(validatePersistenceComposition(syntheticHybridPolicy)).toEqual(syntheticHybridPolicy);
    const policy = structuredClone(syntheticHybridPolicy);
    const local = policy.domains[1];

    local.location = 'local';
    local.visibleMetadata = [];
    local.retention.cloudBackupDays = 0;

    if (local.readers === 'client-keys-only') {
      delete local.objectBackedRecovery;
    }

    expect(validatePersistenceComposition(policy).domains[1].readers).toBe('client-keys-only');
  });
  it.each(['ai', 'analytics', 'jobs'] as const)('rejects unavailable %s processing at composition', (capability) => {
    const policy = structuredClone(syntheticHybridPolicy);

    policy.domains[0].serverProcessing[capability] = true;
    expect(() => validatePersistenceComposition(policy)).toThrow(
      `persistence_adapter_unsupported: domain "operations" rejects ${capability}`,
    );
  });
  it.each(['object-id', 'revision'] as const)('requires projected SaaS metadata %s', (field) => {
    const policy = structuredClone(syntheticHybridPolicy);
    const domain = policy.domains[0];

    domain.visibleMetadata = domain.visibleMetadata.filter((entry) => entry !== field);
    expect(() => validatePersistenceComposition(policy)).toThrow(
      `persistence_adapter_unsupported: domain "operations" rejects metadata (missing "${field}")`,
    );
  });
  it('rejects an unsupported SaaS classification', () => {
    const policy = structuredClone(syntheticHybridPolicy);

    policy.domains[0].classification = 'restricted';
    expect(() => validatePersistenceComposition(policy)).toThrow(
      'persistence_adapter_unsupported: domain "operations" rejects classification "restricted"',
    );
  });
  it.each([
    ['cloud', 'location'],
    ['record-rules', 'authorization.recordRules'],
    ['scope', 'keyScope'],
    ['metadata', 'metadata (missing "device-id")'],
    ['active-retention', 'retention.activeDays'],
  ])('rejects an unsupported client adapter: %s', (kind, diagnostic) => {
    const policy = structuredClone(syntheticHybridPolicy);
    const domain = policy.domains[1];

    if (domain.readers !== 'client-keys-only') {
      throw new Error('synthetic_fixture_invalid');
    }

    if (kind === 'cloud') {
      domain.location = 'cloud';
      delete domain.objectBackedRecovery;
    } else if (kind === 'record-rules') {
      domain.authorization.recordRules = 'domain-required';
    } else if (kind === 'scope') {
      domain.authorization.scope = 'tenant';
    } else if (kind === 'metadata') {
      domain.visibleMetadata = domain.visibleMetadata.filter((field) => field !== 'device-id');
    } else if (kind === 'active-retention') {
      domain.retention.activeDays = 1;
    }

    expect(() => validatePersistenceComposition(policy)).toThrow(
      `persistence_adapter_unsupported: domain "private-resources" rejects ${diagnostic}`,
    );
  });
  it('enables the example only explicitly in development/test and rejects ambiguous or production opt-in', () => {
    expect(persistenceExample({})).toBeUndefined();
    expect(persistenceExample({ PERSISTENCE_EXAMPLE: 'false' })).toBeUndefined();
    for (const NODE_ENV of ['development', 'test']) {
      expect(persistenceExample({ NODE_ENV, PERSISTENCE_EXAMPLE: 'true' })).toEqual(syntheticHybridPolicy);
    }
    for (const environment of [
      { PERSISTENCE_EXAMPLE: 'true' },
      { NODE_ENV: 'production', PERSISTENCE_EXAMPLE: 'true' },
      { NODE_ENV: 'development', PERSISTENCE_EXAMPLE: 'yes' },
    ]) {
      expect(() => persistenceExample(environment)).toThrow('persistence_example_unavailable');
    }
  });
});
