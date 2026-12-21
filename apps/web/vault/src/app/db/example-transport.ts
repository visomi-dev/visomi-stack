import { HttpErrorResponse } from '@angular/common/http';
import {
  createOperationId,
  syncNonceBudgetExhausted,
  syncProtocol,
  syncProtocolSelectionSchema,
  syncReadBody,
  syncStateBody,
  syncWatchBody,
  syncWriteBody,
  syncWriteSchema,
  type CryptoScope,
  type DataEnvelope,
  type SyncHead,
  VaultError,
  type WrappingContext,
} from '@visomi-stack/shared-db';
import {
  encodeBytes,
  membershipCrypto,
  replicaId,
  SyncReplica,
  webCryptoDigest,
  type DeviceCustody,
  type ReplicaStorage,
  type ReplicaTransport,
} from '@visomi-stack/web-frontend-db';
import { firstValueFrom, fromEvent, takeUntil, timer } from 'rxjs';

import type { VaultSession } from '../shared/vault/vault-session';

import { validateExampleEnvelope } from './example-contracts';
import type { ExampleRoster, VerifiedMembership } from './example-membership';
import { isSyncConflict } from './example-sync-conflict';

import type { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import type { Session } from '@visomi-stack/web-angular/app/auth/session/session';

type TransportOptions = {
  api: Pick<DatabaseHttp, 'vault'>;
  session: Pick<Session, 'token'>;
  path: string;
  crypto: Crypto;
  custody: Pick<DeviceCustody, 'ready' | 'sign'>;
  binding: WrappingContext;
  target: CryptoScope;
  registry: () => ExampleRoster | undefined;
  membership?: () => VerifiedMembership | undefined;
};

export async function watchSync(
  session: Session,
  {
    binding,
    target,
    custody,
    view,
    signal,
  }: Pick<SyncSigner, 'binding' | 'target' | 'custody'> & {
    view: Window;
    signal: AbortSignal;
  },
  registry: ExampleRoster,
) {
  if (registry.phase === 'ready') {
    return signedSyncAction(
      { session, binding, target, custody, crypto: view.crypto },
      registry,
      syncWatchBody,
      signal,
    );
  }

  return undefined;
}

async function signSyncWrite(
  crypto: Crypto,
  binding: WrappingContext,
  custody: DeviceCustody,
  { cursor, checkpoint, epoch }: SyncHead & { epoch: number },
  { envelope, current }: { envelope: DataEnvelope; current: () => void },
) {
  const operationId = createOperationId(crypto);
  const body = syncWriteBody({
    protocol: 1,
    operationId,
    expectedRevision: envelope.context.revision - 1,
    head: { cursor, checkpoint },
    envelope,
  });
  const bodyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));

  current();

  const authorization = await custody.sign({
    key: binding.key,
    target: envelope.context.target,
    deviceId: binding.deviceId,
    operationId,
    epoch,
    action: 'sync',
    bodyHash: encodeBytes(new Uint8Array(bodyHash)),
  });

  return syncWriteSchema.parse({ ...body, authorization });
}

export async function prepareSyncWrite(
  {
    storage,
    binding,
    target,
    custody,
    view,
    id,
    replica,
  }: {
    storage: ReplicaStorage;
    binding: WrappingContext;
    target: CryptoScope;
    custody: DeviceCustody;
    view: Window;
    id: string;
    replica: SyncReplica;
  },
  vault: VaultSession,
  objectId: string,
  value: string,
  { current, expectedRevision }: { current: () => void; expectedRevision?: number },
) {
  const pin = await replica.requireWriter();

  current();

  const revision = await storage.revision(id, objectId);

  current();

  await replica.requireWriter(pin);

  current();

  if (expectedRevision !== undefined && revision !== expectedRevision) {
    throw new VaultError('revision-conflict');
  }

  const envelope = await vault.prepare(
    {
      key: binding.key,
      target,
      objectId,
      schemaVersion: 1,
      revision: revision + 1,
      kind: 'record',
      previousCheckpoint: pin.checkpoint,
    },
    value,
  );

  current();

  return signSyncWrite(view.crypto, binding, custody, pin, { envelope, current });
}

export function exampleReplica(
  options: TransportOptions & {
    vault: Pick<VaultSession, 'readEnvelope'> & { writer: () => Pick<ReturnType<VaultSession['writer']>, 'reconcile'> };
    storage: ReplicaStorage;
    minimumEpoch: number;
    current: () => void;
  },
): SyncReplica {
  const { binding, target, vault, storage, minimumEpoch, crypto, current } = options;
  const { key, ownerId } = binding;

  return new SyncReplica(replicaId(ownerId, key, target), key, target, {
    store: storage,
    transport: exampleTransport(options),
    digest: webCryptoDigest(crypto),
    authenticate: (envelope) => {
      current();
      validateExampleEnvelope(binding, target, envelope);

      return vault.readEnvelope(envelope, false);
    },
    minimumEpoch,
    reconcileWriter: (accepted) => vault.writer().reconcile(accepted, current),
    ...(options.membership && {
      checkpoints: {
        crypto: membershipCrypto(crypto),
        membership: options.membership,
        deviceId: binding.deviceId,
        publish: (head, stateDigest, signal) => publishCheckpoint(options, head, stateDigest, signal),
      },
    }),
  });
}

export async function pullExamplePages(replica: SyncReplica, complete: boolean, current: () => void): Promise<void> {
  let more: boolean;

  do {
    const page = await replica.pull(complete);

    current();

    more = page.more;
  } while (more);
}

function exampleTransport(options: TransportOptions): ReplicaTransport {
  const { api, path } = options;
  const supported = syncProtocol.supported.filter((version) => version >= syncProtocol.minimum);

  return {
    async pull(head, signal) {
      const registry = options.registry();

      if (!registry) {
        throw new VaultError('unavailable');
      }

      const body = {
        protocols: supported,
        head,
        limit: registry.objectBackup ? 100 : 25,
        writerState: true as const,
        ...(options.membership && { signedState: true as const }),
      };
      const authorization = await signedSyncAction(options, registry, (csrf) => syncReadBody(body, csrf), signal);
      const request = { ...body, authorization };

      const response = await retryRestore(() => api.vault(`${path}/sync/pull`, request, signal), signal);

      requireSyncProtocol(response, supported);

      return response;
    },
    async push(value, signal) {
      requireSyncProtocol(value, supported);

      // The outbox already binds its version in the signature. Offer that version for this retry.
      const protocols = [value.protocol];
      const response = await api.vault(`${path}/sync/push`, { ...value, protocols }, signal).catch((error: unknown) => {
        if (
          error instanceof HttpErrorResponse &&
          error.status === 409 &&
          error.error?.error === syncNonceBudgetExhausted
        ) {
          throw new VaultError('nonce-budget-exhausted');
        }

        throw error;
      });

      requireSyncProtocol(response, protocols);

      return response;
    },
  };
}

async function publishCheckpoint(options: TransportOptions, head: SyncHead, stateDigest: string, signal: AbortSignal) {
  const { binding, crypto, path, api, custody } = options;
  const membership = options.membership?.();
  const registry = options.registry();

  if (
    !membership ||
    registry?.phase !== 'ready' ||
    registry.key.generation !== binding.key.generation ||
    registry.epoch !== membership.head.pin.epoch
  ) {
    return;
  }

  const proof = { head, stateDigest, membershipCheckpoint: membership.head.pin.checkpoint };
  const bodyHash = await webCryptoDigest(crypto)(JSON.stringify(syncStateBody(proof)));
  const authorization = await custody.sign({
    key: binding.key,
    target: options.target,
    deviceId: binding.deviceId,
    epoch: registry.epoch,
    operationId: createOperationId(crypto),
    action: 'sync',
    bodyHash,
  });

  signal.throwIfAborted();

  await api.vault(`${path}/sync/checkpoint`, { ...proof, authorization }, signal).catch((error: unknown) => {
    if (
      signal.aborted ||
      !(error instanceof HttpErrorResponse) ||
      (error.status !== 0 && error.status !== 409 && error.status !== 429 && error.status < 500)
    ) {
      throw error;
    }
  });
}

function requireSyncProtocol(response: unknown, offered: readonly number[]): void {
  const selection = syncProtocolSelectionSchema.safeParse(response);

  if (!selection.success || !offered.includes(selection.data.protocol)) {
    throw new VaultError('unsupported-version');
  }
}

type SyncSigner = Pick<TransportOptions, 'session' | 'crypto' | 'custody' | 'binding' | 'target'>;

async function signedSyncAction(
  { session, crypto, custody, binding, target }: SyncSigner,
  registry: { key: WrappingContext['key']; epoch: number },
  body: (csrf: string) => unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();

  // A vault lock can clear the signer while the replica is preparing a pull.
  if (!custody.ready) {
    throw new VaultError('locked');
  }

  if (registry.key.generation !== binding.key.generation) {
    throw new VaultError('recovery-required');
  }

  const csrf = await session.token();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body(csrf))));

  signal.throwIfAborted();

  const proof = await custody.sign({
    key: binding.key,
    target,
    deviceId: binding.deviceId,
    epoch: registry.epoch,
    operationId: createOperationId(crypto),
    action: 'sync',
    bodyHash: encodeBytes(new Uint8Array(digest)),
  });

  signal.throwIfAborted();

  return proof;
}

async function retryRestore(request: () => Promise<unknown>, signal: AbortSignal): Promise<unknown> {
  // Stay inside this pull so the replica can retain verified pages until its atomic commit.
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();

    try {
      const value = await request();

      return value;
    } catch (error) {
      if (!(error instanceof HttpErrorResponse) || error.status !== 429 || attempt === 2) {
        throw error;
      }

      signal.throwIfAborted();
      const seconds = Number(error.headers.get('Retry-After'));
      const wait = seconds > 0 && seconds <= 60 ? Math.ceil(seconds) : 60;

      await firstValueFrom(timer(wait * 1000).pipe(takeUntil(fromEvent(signal, 'abort'))), {
        defaultValue: undefined,
      });
    }
  }
}

export async function readLocalNote(
  storage: ReplicaStorage,
  id: string,
  objectId: string,
  includePending = true,
): Promise<{ envelope?: DataEnvelope; pending: boolean }> {
  const pending = await (includePending && storage.pending(id));
  const staged = pending && pending.envelope.context.objectId === objectId;
  const envelope = await (staged ? pending.envelope : storage.unit(id, objectId));

  return { envelope: envelope?.context.kind === 'tombstone' ? undefined : envelope, pending: Boolean(pending) };
}

export async function synchronizeExampleReplica({
  access,
  objectId,
  flush,
  reconcile = false,
  backed,
  current,
  onPending,
  onConflict,
}: {
  access: { storage: ReplicaStorage; replica: SyncReplica; id: string };
  objectId: string;
  flush: boolean;
  reconcile?: boolean;
  backed: boolean;
  current: () => void;
  onPending: (envelope?: DataEnvelope) => void;
  onConflict: () => void;
}) {
  const { storage, replica, id } = access;
  const pending = await storage.pending(id);

  current();
  onPending(pending?.envelope);

  if (pending && reconcile) {
    await pullExamplePages(replica, backed, current);
  }

  if (pending && !flush) {
    const envelope = pending.envelope.context.objectId === objectId ? pending.envelope : undefined;

    return { synced: false as const, envelope };
  }

  try {
    await (pending ? replica.flush(backed) : pullExamplePages(replica, backed, current));

    current();
  } catch (error) {
    current();

    if (isSyncConflict(error)) {
      onConflict();
    }

    throw error;
  }

  const [value, pin] = await Promise.all([storage.unit(id, objectId), backed && storage.pin(id)]);

  current();

  return {
    synced: true as const,
    cursor: pin ? pin.cursor : null,
    envelope: value?.context.kind === 'tombstone' ? undefined : value,
  };
}

export async function acceptSynchronizedReplica(
  { storage, replica, id }: { storage: ReplicaStorage; replica: SyncReplica; id: string },
  objectId: string,
  backed: boolean,
  current: () => void,
  display: (envelope: DataEnvelope) => Promise<void>,
): Promise<DataEnvelope | undefined> {
  const pending = await storage.pending(id);

  current();

  if (pending?.envelope.context.objectId !== objectId) {
    throw new VaultError('revision-conflict');
  }

  await pullExamplePages(replica, backed, current);

  const { envelope } = await readLocalNote(storage, id, objectId, false);

  current();

  // Keep the pending write until the synchronized version can actually be opened.
  if (envelope) {
    await display(envelope);
  }

  await replica.resolve(pending.operationId, null);

  current();

  return envelope;
}

export type OpenMode = 'sync' | 'verify' | 'local';

export function finishLocalOpen(
  mode: OpenMode,
  pin: Uint8Array | undefined,
  { sync, verify }: { sync: () => Promise<void>; verify: () => Promise<void> },
): Promise<void> | undefined {
  if (!pin && mode === 'sync') {
    return sync();
  }

  return mode === 'local' ? undefined : verify();
}

export function displayExampleEnvelope(
  vault: VaultSession,
  binding: WrappingContext,
  target: CryptoScope,
  objectId: string,
  envelope: DataEnvelope,
): Promise<void> {
  validateExampleEnvelope(binding, target, envelope);

  if (envelope.context.objectId !== objectId) {
    throw new VaultError('corrupt');
  }

  return vault.readEnvelope(envelope);
}
