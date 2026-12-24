import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { persistenceSchema, vaultSchema } from '@visomi-stack/backend-db';
import { backupS3Client } from '@visomi-stack/dev-testing/s3';
import {
  retentionDayMs,
  serializeDataEnvelope,
  syncHeadSchema,
  syncRecoverySchema,
  syncStateUnit,
} from '@visomi-stack/shared-db';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, expect, it, vi } from 'vitest';

import { Access, ScheduledVaultMaintenanceSkipped } from '../../src/access/service';
import { backupReferenceSchema } from '../../src/db/backup-payload';
import { cloudExamplePolicy } from '../../src/db/cloud-example';
import { PersistenceMaintenance } from '../../src/db/maintenance';

import {
  backupObjects,
  enableBackupObjects,
  fixture,
  origin,
  policy,
  postgres,
  resource,
  s3Endpoint,
  s3Environment,
} from './support/persistence';
import { boot, identity, membershipHead, push, request, signedPull, signedState, vaultBase } from './support/vault';

enableBackupObjects((objects) => objects);

const { scopes, tenants, records } = persistenceSchema;
const { backupStaging, keyChallenges, keyScopes, opaqueCommands, opaqueEvents, opaqueUnits } = vaultSchema;
const entry = resolve(import.meta.dirname, '../../../../../dist/apps/web/api/maintenance.js');
const execute = promisify(execFile);
const domain = 'private-resources';
const ago = (days: number) => new Date(Date.now() - days * retentionDayMs);

const blockClients = `
  import Module from 'node:module';
  const load = Module._load;
  Module._load = function (name, ...args) {
    const exports = load.call(this, name, ...args);
    const key = { pg: 'Pool', '@bradenmacdonald/s3-lite-client': 'S3Client' }[name];
    return key ? { ...exports, [key]: class { constructor() { process.exit(93); } } } : exports;
  };
`;
const failDelete = `
  const request = globalThis.fetch;
  globalThis.fetch = (url, options) => options?.method === 'DELETE'
    ? Promise.reject(new Error('Synthetic storage failure'))
    : request(url, options);
`;
const pauseDelete = `
  const request = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (options?.method === 'DELETE') {
      await new Promise((resume) => {
        process.once('message', resume);
        process.send('deleting');
      });
    }
    return request(url, options);
  };
`;
const preload = (script: string) => ['--import', `data:text/javascript,${encodeURIComponent(script)}`];

function environment(overrides: NodeJS.ProcessEnv = {}) {
  return {
    NODE_ENV: 'test',
    VAULT_MAINTENANCE_ENABLED: 'true',
    DATABASE_URL: postgres.url,
    ...s3Environment,
    ...overrides,
  };
}

function summary(stdout: string) {
  return stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
    .filter((line) => Object.hasOwn(line, 'workspacesProcessed'))[0];
}

async function invoke(overrides?: NodeJS.ProcessEnv, script?: string) {
  const options = { env: environment(overrides) };
  const args = [...(script ? preload(script) : []), entry];
  const result = await execute(process.execPath, args, options).then(
    (output) => ({ ...output, code: 0 }),
    (error: { stdout: string; stderr: string; code: number }) => error,
  );

  expect(result.stderr).toBe('');

  return result;
}

function pausedInvocation() {
  const child = fork(entry, {
    env: environment(),
    execArgv: preload(pauseDelete),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let stdout = '';
  let stderr = '';

  child.stdout!.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const done = once(child, 'close').then(([code]) => ({ code, stdout, stderr }));

  return {
    child,
    done,
    deleting: () => Promise.race([once(child, 'message').then(([message]) => message), done.then(() => undefined)]),
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Target = Fixture['target'];

async function objectScope(f: Fixture, target: Target) {
  const path = vaultBase(target);
  const device = identity();
  const proof = await boot({ ...f, target }, device);
  const publish = async (write: ReturnType<typeof push>) => {
    const result = await f.owner.call(`${path}/sync/push`, 'POST', write);

    expect(result.status).toBe(200);

    return syncHeadSchema.parse(result.body);
  };

  return { path, device, proof, publish };
}

function addReceipts(target: Target, userId: string, size: number) {
  return resource.db.insert(opaqueCommands).values(
    Array.from({ length: size }, () => ({
      ...target,
      userId,
      domain,
      operationId: randomUUID(),
      fingerprint: 'synthetic-fingerprint',
      cursor: 1,
      checkpoint: 'synthetic-checkpoint',
      createdAt: ago(31),
    })),
  );
}

beforeEach(async () => {
  await resource.db.delete(backupStaging);

  await resource.db.delete(tenants);
});

it('runs only when enabled and compacts signed Vault history past the retention cutoff', async () => {
  const f = await fixture();
  const access = new Access(resource.db, policy);
  const target = await access.createScope(f.owner.actor, f.tenant, { kind: 'resource' }, true);
  const { path, device, proof, publish } = await objectScope(f, target);
  const first = push(device, proof);
  const firstHead = await publish(first);
  const id = first.envelope.context.objectId;
  const tombstone = push(device, proof, { id, head: firstHead, revision: 2, kind: 'tombstone' });
  const tombstoneHead = await publish(tombstone);
  const live = push(device, proof, { head: tombstoneHead });
  const head = await publish(live);
  const membership = await membershipHead(f.owner, target);
  const certificate = await signedState(device, membership, head, [tombstone.envelope, live.envelope]);

  await expect(f.owner.call(`${path}/sync/checkpoint`, 'POST', certificate)).resolves.toMatchObject({ status: 200 });

  const events = () =>
    resource.db
      .select()
      .from(opaqueEvents)
      .where(eq(opaqueEvents.scopeId, target.scopeId))
      .orderBy(asc(opaqueEvents.cursor));
  const [oldEvent, deletedEvent, recentEvent] = await events();
  const objectKey = (envelope: unknown) =>
    `vault-backups/${target.scopeId}/${backupReferenceSchema.parse(envelope).id}`;
  const s3 = backupS3Client(s3Endpoint);

  await resource.db
    .update(opaqueEvents)
    .set({ createdAt: ago(31) })
    .where(eq(opaqueEvents.scopeId, target.scopeId));

  await resource.db
    .update(opaqueEvents)
    .set({ createdAt: ago(29.99) })
    .where(eq(opaqueEvents.checkpoint, recentEvent.checkpoint));

  await resource.db
    .update(opaqueUnits)
    .set({ updatedAt: ago(31) })
    .where(eq(opaqueUnits.id, id));

  for (const enabled of [undefined, 'false', 'TRUE']) {
    const result = await invoke({ VAULT_MAINTENANCE_ENABLED: enabled }, blockClients);

    expect(result.code).toBe(enabled === 'TRUE' ? 1 : 0);

    if (enabled !== 'TRUE') {
      expect(result.stdout).toBe('');
    }
  }

  await expect(invoke({ DATABASE_URL: undefined }, blockClients)).resolves.toMatchObject({ code: 1 });

  await expect(invoke({ PRIVATE_S3_BUCKET: undefined }, blockClients)).resolves.toMatchObject({ code: 1 });

  await expect(
    execute(process.execPath, [...preload(blockClients), '-e', `require(${JSON.stringify(entry)})`], {
      env: environment(),
    }),
  ).resolves.toEqual({ stdout: '', stderr: '' });

  await expect(events()).resolves.toHaveLength(3);

  const retained = await s3('GET', objectKey(deletedEvent.envelope));

  await retained.body?.cancel();

  const unsignedTarget = await access.createScope(f.owner.actor, f.tenant, { kind: 'resource' }, true);
  const unsigned = await objectScope(f, unsignedTarget);
  const unsignedHead = await unsigned.publish(push(unsigned.device, unsigned.proof));

  await resource.db
    .update(opaqueEvents)
    .set({ createdAt: ago(31) })
    .where(eq(opaqueEvents.scopeId, unsignedTarget.scopeId));

  const excluding = [f.target];
  const deleting = await access.createScope(f.owner.actor, f.tenant, { kind: 'resource' }, true);

  await resource.db.update(scopes).set({ deletingBackup: true }).where(eq(scopes.id, deleting.scopeId));

  excluding.push(deleting);
  const otherTenant = await access.createTenant(f.owner.actor);
  const mismatched = await access.createScope(f.owner.actor, otherTenant, { kind: 'resource' }, true);

  await resource.db.update(tenants).set({ policyHash: 'different-policy' }).where(eq(tenants.id, otherTenant.tenantId));

  excluding.push(mismatched);
  const cloud = new Access(resource.db, cloudExamplePolicy);
  const cloudTenant = await cloud.createTenant(f.owner.actor);
  const cloudTarget = await cloud.createScope(f.owner.actor, cloudTenant, { kind: 'resource' }, true);

  excluding.push(cloudTarget);

  const ownerId = f.owner.actor.principal.id;

  for (const excluded of excluding) {
    await addReceipts(excluded, ownerId, 1);
  }

  await resource.db.insert(records).values(
    [
      { ...target, domain: 'operations' },
      { ...cloudTarget, domain: 'cloud-notes' },
    ].map((scope) => ({
      ...scope,
      id: randomUUID(),
      ownerId,
      audience: 'owner' as const,
      title: 'Synthetic title',
      body: 'Synthetic body',
      revision: 1,
      createdAt: ago(100),
    })),
  );

  const retainedRecords = await resource.db.select().from(records).orderBy(asc(records.id));
  const retainedReceipts = await resource.db.select().from(opaqueCommands).orderBy(asc(opaqueCommands.operationId));
  const anonymous = await fetch(`${origin}${path}/maintenance`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ limit: 100 }),
  });

  expect(anonymous.status).toBe(401);

  await anonymous.body?.cancel();

  const result = await invoke();

  expect(result.code).toBe(0);
  expect(summary(result.stdout)).toEqual({
    completed: true,
    workspacesProcessed: 2,
    workspacesSkipped: 1,
    workspacesFailed: 0,
    workspacesWithRemainingWork: 0,
    receipts: 0,
    scrubbed: 0,
    purged: 0,
    events: 2,
    tombstones: 1,
    challenges: 0,
    abandonedObjects: 0,
    publishedObjects: 2,
  });
  expect(result.stdout).not.toContain(target.scopeId);
  expect(result.stdout).not.toContain(s3Endpoint);

  await expect(events()).resolves.toMatchObject([{ checkpoint: head.checkpoint }]);

  await expect(
    resource.db.select().from(opaqueEvents).where(eq(opaqueEvents.scopeId, unsignedTarget.scopeId)),
  ).resolves.toMatchObject([{ checkpoint: unsignedHead.checkpoint }]);

  await expect(resource.db.select().from(records).orderBy(asc(records.id))).resolves.toEqual(retainedRecords);

  await expect(resource.db.select().from(opaqueCommands).orderBy(asc(opaqueCommands.operationId))).resolves.toEqual(
    retainedReceipts,
  );

  await expect(resource.db.select().from(opaqueUnits).where(eq(opaqueUnits.id, id))).resolves.toMatchObject([
    { id, revision: 2, tombstone: true, envelope: null, bytes: 0 },
  ]);

  for (const event of [oldEvent, deletedEvent]) {
    await expect(s3('GET', objectKey(event.envelope))).rejects.toThrow('isolated_s3_request_failed');
  }

  const liveObject = await s3('GET', objectKey(recentEvent.envelope));

  await expect(liveObject.text()).resolves.toBe(serializeDataEnvelope(live.envelope));

  const pull = await f.owner.call(
    `${path}/sync/pull`,
    'POST',
    signedPull(f.owner.browserAuth.csrf, device, proof.key, {
      protocol: 1,
      head: { cursor: 0, checkpoint: null },
      signedState: true,
    }),
  );

  expect(pull.status).toBe(200);
  expect(syncRecoverySchema.parse(pull.body).units).toEqual(
    [syncStateUnit(tombstone.envelope), syncStateUnit(live.envelope)].sort((a, b) =>
      a.objectId.localeCompare(b.objectId),
    ),
  );

  const work = vi.fn(async () => undefined);
  const forbidden = { code: 'scope_access_denied' };

  await expect(access.withScheduledVaultMaintenance(target, 'operations', work)).rejects.toMatchObject(forbidden);

  await expect(cloud.withScheduledVaultMaintenance(cloudTarget, domain, work)).rejects.toMatchObject(forbidden);

  await expect(
    new PersistenceMaintenance(access).runScheduledVaultBatch(target, 'operations', { limit: 1 }),
  ).rejects.toMatchObject({ code: 'domain_adapter_incompatible' });

  for (const unavailable of [
    ...excluding,
    f.tenant,
    { ...target, scopeId: randomUUID() },
    { ...target, tenantId: randomUUID() },
  ]) {
    await expect(access.withScheduledVaultMaintenance(unavailable, domain, work)).rejects.toBeInstanceOf(
      ScheduledVaultMaintenanceSkipped,
    );
  }

  const group = eq(scopes.id, f.group.scopeId);

  await resource.db.update(scopes).set({ parentId: f.target.scopeId }).where(group);

  await expect(access.withScheduledVaultMaintenance(f.target, domain, work)).rejects.toMatchObject(forbidden);

  await resource.db.update(scopes).set({ parentId: f.tenant.scopeId }).where(group);

  expect(work).not.toHaveBeenCalled();
}, 30_000);

it('continues past a failed workspace and another page, then drains overlapping runs on SIGTERM', async () => {
  const f = await fixture();
  const ownerId = f.owner.actor.principal.id;
  const targets = Array.from({ length: 34 }, (_, i) => ({
    tenantId: f.tenant.tenantId,
    scopeId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  }));
  const first = targets[0];
  const last = targets.at(-1)!;

  await resource.db.insert(scopes).values(
    targets.map(({ tenantId, scopeId }) => ({
      id: scopeId,
      tenantId,
      parentId: tenantId,
      kind: 'resource' as const,
      objectBackup: true,
    })),
  );

  const challengeDevice = identity();
  const challenge = await request(f.owner, last, challengeDevice);

  await resource.db
    .update(keyChallenges)
    .set({ expiresAt: ago(1) })
    .where(eq(keyChallenges.id, challenge.requestId));

  const stagedId = randomUUID();
  const key = `vault-backups/${first.scopeId}/${stagedId}`;
  const s3 = backupS3Client(s3Endpoint);

  await resource.db.insert(backupStaging).values({
    ...first,
    id: stagedId,
    ownerId,
    operationId: randomUUID(),
    fingerprint: 'synthetic-staging',
    bytes: 1,
    expiresAt: ago(1),
  });

  const staged = await s3('PUT', key, 'x');

  await staged.body?.cancel();

  const maintenance = new PersistenceMaintenance(new Access(resource.db, policy), backupObjects);
  const unavailable = vi.spyOn(backupObjects!, 'delete').mockRejectedValueOnce(new Error('Synthetic delete failure'));

  try {
    await expect(maintenance.runScheduledVaultBatch(first, domain, { limit: 100 })).rejects.toMatchObject({
      code: 'vault_backup_unavailable',
    });
  } finally {
    unavailable.mockRestore();
  }

  await addReceipts(first, ownerId, 601);

  await addReceipts(last, ownerId, 1);

  const failure = await invoke({}, failDelete);

  expect(failure.code).toBe(1);
  expect(failure.stdout).not.toContain('Synthetic storage failure');
  expect(summary(failure.stdout)).toMatchObject({
    completed: true,
    workspacesProcessed: 33,
    workspacesFailed: 1,
    workspacesWithRemainingWork: 0,
    receipts: 1,
    challenges: 1,
    abandonedObjects: 0,
  });

  await expect(
    resource.db.select().from(opaqueCommands).where(eq(opaqueCommands.scopeId, first.scopeId)),
  ).resolves.toHaveLength(501);

  await expect(
    resource.db.select().from(opaqueCommands).where(eq(opaqueCommands.scopeId, last.scopeId)),
  ).resolves.toEqual([]);

  await expect(resource.db.select().from(backupStaging)).resolves.toHaveLength(1);

  const stopping = pausedInvocation();
  let overlapping: ReturnType<typeof pausedInvocation> | undefined;

  try {
    await expect(stopping.deleting()).resolves.toBe('deleting');

    overlapping = pausedInvocation();

    await expect(overlapping.deleting()).resolves.toBe('deleting');

    stopping.child.kill('SIGTERM');
    stopping.child.send('resume');
    const interrupted = await stopping.done;

    expect(interrupted).toMatchObject({ code: 0, stderr: '' });
    expect(summary(interrupted.stdout)).toMatchObject({
      completed: false,
      workspacesProcessed: 1,
      workspacesFailed: 0,
      workspacesWithRemainingWork: 0,
      receipts: 100,
      abandonedObjects: 1,
    });

    await expect(resource.db.select().from(backupStaging)).resolves.toEqual([]);

    overlapping.child.send('resume');
    const completed = await overlapping.done;

    expect(completed).toMatchObject({ code: 0, stderr: '' });
    expect(summary(completed.stdout)).toMatchObject({
      completed: true,
      workspacesProcessed: 34,
      workspacesFailed: 0,
      workspacesWithRemainingWork: 1,
      receipts: 400,
      abandonedObjects: 0,
    });

    await expect(resource.db.select().from(opaqueCommands)).resolves.toHaveLength(1);

    await expect(resource.db.select().from(keyChallenges)).resolves.toEqual([]);

    await expect(resource.db.select().from(keyScopes)).resolves.toEqual([]);

    await expect(s3('GET', key)).rejects.toThrow('isolated_s3_request_failed');

    const remaining = await invoke();

    expect(remaining.code).toBe(0);
    expect(summary(remaining.stdout)).toMatchObject({
      completed: true,
      workspacesProcessed: 34,
      workspacesFailed: 0,
      workspacesWithRemainingWork: 0,
      receipts: 1,
    });

    await expect(resource.db.select().from(opaqueCommands)).resolves.toEqual([]);
  } finally {
    if (stopping.child.exitCode === null) {
      stopping.child.kill('SIGKILL');
    }

    if (overlapping?.child.exitCode === null) {
      overlapping.child.kill('SIGKILL');
    }

    await Promise.all([stopping.done, overlapping?.done]);
  }
}, 30_000);
