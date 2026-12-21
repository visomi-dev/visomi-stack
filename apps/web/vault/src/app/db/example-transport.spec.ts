import { HttpErrorResponse } from '@angular/common/http';
import {
  createOperationId,
  dataEnvelopeSchema,
  syncCheckpointMessage,
  syncStateUnit,
  syncWriteSchema,
  type WrappingContext,
} from '@visomi-stack/shared-db';
import { encodeBytes, type DeviceCustody, type ReplicaStorage } from '@visomi-stack/web-frontend-db';

import type { VaultSession } from '../shared/vault/vault-session';

import { exampleLocalKey } from './example-contracts';
import type { ExampleRoster, VerifiedMembership } from './example-membership';
import { exampleReplica } from './example-transport';

import type { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';

async function fixture(objectBackup?: true, keyScope: 'resource' | 'tenant' = 'resource', signedState = false) {
  const tenantId = crypto.randomUUID();
  const scopeId = crypto.randomUUID();
  const key = exampleLocalKey({ tenantId, scopeId });
  const target = key.scope;
  const binding: WrappingContext = {
    key: { ...key, scope: keyScope === 'tenant' ? { kind: 'tenant', tenantId } : target, generation: 1 },
    ownerId: crypto.randomUUID(),
    deviceId: crypto.randomUUID(),
    method: 'passkey-prf',
    methodId: 'AQ',
    origin: 'https://synthetic.example.test',
  };
  const head = { cursor: 0, checkpoint: null };
  const envelope = dataEnvelopeSchema.parse({
    format: 'visomi.data',
    version: 1,
    algorithm: 'A256GCM',
    nonce: encodeBytes(new Uint8Array(12)),
    ciphertext: encodeBytes(new Uint8Array(17)),
    context: {
      key: binding.key,
      target,
      objectId: scopeId,
      schemaVersion: 1,
      revision: 1,
      kind: 'record',
      previousCheckpoint: null,
    },
  });
  const operationId = createOperationId(crypto);
  const signature = encodeBytes(new Uint8Array(64));
  const pending = syncWriteSchema.parse({
    protocol: 1,
    operationId,
    expectedRevision: 0,
    head,
    envelope,
    authorization: {
      key: binding.key,
      target: envelope.context.target,
      deviceId: binding.deviceId,
      operationId,
      epoch: 1,
      action: 'sync',
      bodyHash: encodeBytes(new Uint8Array(32)),
      signature,
    },
  });
  const readEnvelope = vi.fn<VaultSession['readEnvelope']>();
  const reconcile = vi.fn();
  const vault = vi.fn<DatabaseHttp['vault']>();
  const sign = vi.fn<DeviceCustody['sign']>(async (action) => ({ ...action, signature }));
  const custody = { ready: true, sign };
  const storage = {
    pin: vi.fn<ReplicaStorage['pin']>(async () => ({ ...head, generation: 1, epoch: 1 })),
    commit: vi.fn<ReplicaStorage['commit']>(),
    unit: vi.fn<ReplicaStorage['unit']>(),
    revision: vi.fn<ReplicaStorage['revision']>(),
    snapshot: vi.fn<ReplicaStorage['snapshot']>(),
    requiresRebase: vi.fn<ReplicaStorage['requiresRebase']>(),
    enqueue: vi.fn<ReplicaStorage['enqueue']>(),
    pending: vi.fn(async () => pending),
    acknowledged: vi.fn<ReplicaStorage['acknowledged']>(),
    resolve: vi.fn<ReplicaStorage['resolve']>(),
  };
  const registry: ExampleRoster = {
    key: binding.key,
    epoch: 1,
    phase: 'ready',
    membership: { ownerId: binding.ownerId, records: [] },
    devices: [],
    objectBackup,
  };
  const membership: VerifiedMembership = {
    head: {
      key: binding.key,
      ownerId: binding.ownerId,
      pin: { epoch: registry.epoch, checkpoint: encodeBytes(new Uint8Array(32).fill(1)) },
      members: new Map(),
      previouslyEnrolled: new Set(),
      rotating: false,
    },
    records: [],
  };
  const replica = exampleReplica({
    api: { vault },
    session: { token: async () => 'synthetic-csrf' },
    path: '/fixture',
    crypto,
    custody,
    binding,
    target: envelope.context.target,
    registry: () => registry,
    membership: signedState ? () => membership : undefined,
    vault: { readEnvelope, writer: () => ({ reconcile }) },
    storage,
    minimumEpoch: 1,
    current: vi.fn(),
  });
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(syncCheckpointMessage(1, null, envelope)),
  );
  const committed = { cursor: 1, checkpoint: encodeBytes(new Uint8Array(digest)) };
  const page = {
    protocol: 1,
    generation: 1,
    epoch: 1,
    phase: 'ready',
    head: committed,
    events: [{ ...committed, previousCheckpoint: null, envelope }],
    more: false,
    writerAccepted: 1,
  };

  return {
    replica,
    storage,
    vault,
    sign,
    custody,
    readEnvelope,
    reconcile,
    pending,
    page,
    head,
    membership,
    target: envelope.context.target,
  };
}

it.each([undefined, true] as const)('signs the pull offer and target (object backup: %s)', async (backed) => {
  const f = await fixture(backed, 'tenant');
  const limit = backed ? 100 : 25;

  f.vault.mockResolvedValue(f.page);

  await f.replica.pull();

  const bytes = new TextEncoder().encode(
    JSON.stringify(['pull', [1], 0, null, limit, 'synthetic-csrf', 'writer-state']),
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);

  expect(f.vault).toHaveBeenCalledExactlyOnceWith(
    '/fixture/sync/pull',
    {
      protocols: [1],
      head: f.head,
      limit,
      writerState: true,
      authorization: expect.objectContaining({ target: f.target, bodyHash: encodeBytes(new Uint8Array(digest)) }),
    },
    expect.any(AbortSignal),
  );

  expect(f.storage.commit).toHaveBeenCalledOnce();
});

it.each([undefined, 0, 2])('rejects a pull with selected protocol %s before using its page', async (protocol) => {
  const f = await fixture();

  f.vault.mockResolvedValue({ ...f.page, protocol });

  await expect(f.replica.pull()).rejects.toMatchObject({ code: 'unsupported-version' });

  expect(f.readEnvelope).not.toHaveBeenCalled();
  expect(f.storage.commit).not.toHaveBeenCalled();
});

it('publishes a requested signed checkpoint and reconciles the object-backed writer', async () => {
  const f = await fixture(true, 'resource', true);

  f.vault.mockResolvedValueOnce({ ...f.page, checkpointRequested: true }).mockResolvedValueOnce(f.page.head);
  f.storage.snapshot.mockResolvedValue([syncStateUnit(f.pending.envelope)]);
  f.storage.commit.mockImplementation(async (_id, _current, next) => {
    f.storage.pin.mockResolvedValue(next);
  });

  await f.replica.pull();

  expect(f.vault).toHaveBeenNthCalledWith(
    1,
    '/fixture/sync/pull',
    expect.objectContaining({ signedState: true, writerState: true }),
    expect.any(AbortSignal),
  );

  expect(f.vault).toHaveBeenNthCalledWith(
    2,
    '/fixture/sync/checkpoint',
    expect.objectContaining({
      head: f.page.head,
      membershipCheckpoint: f.membership.head.pin.checkpoint,
      authorization: expect.objectContaining({ epoch: f.page.epoch, action: 'sync' }),
    }),
    expect.any(AbortSignal),
  );

  expect(f.reconcile).toHaveBeenCalledExactlyOnceWith(f.page.writerAccepted, expect.any(Function));

  await expect(f.replica.requireWriter()).resolves.toMatchObject(f.page.head);
});

it('retries the stored v1 outbox as signed and checks the receipt before pulling or acknowledging it', async () => {
  const f = await fixture();

  f.vault
    .mockResolvedValueOnce({ ...f.page.head, protocol: 2 })
    .mockResolvedValueOnce({ ...f.page.head, protocol: 1 })
    .mockResolvedValueOnce(f.page);

  await expect(f.replica.flush()).rejects.toMatchObject({ code: 'unsupported-version' });

  expect(f.vault).toHaveBeenCalledOnce();
  expect(f.storage.commit).not.toHaveBeenCalled();
  expect(f.storage.acknowledged).not.toHaveBeenCalled();

  await f.replica.flush();

  expect(f.vault.mock.calls.map(([path, body]) => [path, body])).toEqual([
    ['/fixture/sync/push', { ...f.pending, protocols: [1] }],
    ['/fixture/sync/push', { ...f.pending, protocols: [1] }],
    [
      '/fixture/sync/pull',
      {
        protocols: [1],
        head: f.head,
        limit: 25,
        writerState: true,
        authorization: expect.objectContaining({ target: f.target }),
      },
    ],
  ]);

  expect(f.sign).toHaveBeenCalledOnce();
  expect(f.storage.acknowledged).toHaveBeenCalledExactlyOnceWith(expect.any(String), f.pending.operationId);
});

it('reports a local lock when custody locks while a pull is preparing', async () => {
  const f = await fixture();
  const pin = await f.storage.pin('fixture');

  f.storage.pin.mockImplementationOnce(async () => {
    f.custody.ready = false;

    return pin;
  });

  await expect(f.replica.pull()).rejects.toMatchObject({ code: 'locked' });

  expect(f.sign).not.toHaveBeenCalled();
  expect(f.vault).not.toHaveBeenCalled();
});

it('preserves the outbox and surfaces the typed nonce-budget rejection', async () => {
  const f = await fixture();

  f.vault.mockRejectedValue(new HttpErrorResponse({ status: 409, error: { error: 'nonce_budget_exhausted' } }));

  await expect(f.replica.flush()).rejects.toMatchObject({ code: 'nonce-budget-exhausted' });

  expect(f.storage.commit).not.toHaveBeenCalled();
  expect(f.storage.acknowledged).not.toHaveBeenCalled();
});
