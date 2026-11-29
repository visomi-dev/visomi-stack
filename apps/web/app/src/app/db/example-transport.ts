import {
  createOperationId,
  syncReadBody,
  syncWatchBody,
  syncWriteSchema,
  type DataEnvelope,
  type SyncHead,
  VaultError,
  type WrappingContext,
} from '@visomi-stack/shared-db';
import {
  encodeBytes,
  replicaId,
  SyncReplica,
  type DeviceCustody,
  type ReplicaStorage,
  type ReplicaTransport,
} from '@visomi-stack/web-frontend-db';

import type { Session } from '../auth/session/session';
import type { DatabaseHttp } from '../shared/db/http';
import type { VaultSession } from '../shared/vault/vault-session';

import { validateExampleEnvelope } from './example-contracts';
import type { ExampleRoster } from './example-membership';

type TransportOptions = {
  api: DatabaseHttp;
  session: Session;
  path: string;
  crypto: Crypto;
  custody: DeviceCustody;
  binding: WrappingContext;
  registry: () => ExampleRoster | undefined;
};

export async function watchBackup(
  session: Session,
  { binding, custody, view, signal }: Pick<SyncSigner, 'binding' | 'custody'> & { view: Window; signal: AbortSignal },
  registry: ExampleRoster,
) {
  if (registry.objectBackup && registry.phase === 'ready') {
    return signedSyncAction({ session, binding, custody, crypto: view.crypto }, registry, syncWatchBody, signal);
  }

  return undefined;
}

export async function signSyncWrite(
  crypto: Crypto,
  binding: WrappingContext,
  custody: DeviceCustody,
  { cursor, checkpoint, epoch }: SyncHead & { epoch: number },
  envelope: DataEnvelope,
  current: () => void,
) {
  const operationId = createOperationId(crypto);
  const body = {
    protocol: 1 as const,
    operationId,
    expectedRevision: envelope.context.revision - 1,
    head: { cursor, checkpoint },
    envelope,
  };
  const bodyHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body)));

  current();

  const authorization = await custody.sign({
    key: binding.key,
    deviceId: binding.deviceId,
    operationId,
    epoch,
    action: 'sync',
    bodyHash: encodeBytes(new Uint8Array(bodyHash)),
  });

  return syncWriteSchema.parse({ ...body, authorization });
}

export function exampleReplica(
  options: TransportOptions & {
    vault: VaultSession;
    storage: ReplicaStorage;
    minimumEpoch: number;
    current: () => void;
  },
): SyncReplica {
  const { binding, vault, storage, minimumEpoch, crypto, current } = options;
  const { key, ownerId } = binding;

  return new SyncReplica(
    replicaId(ownerId, key, key.scope),
    key,
    key.scope,
    storage,
    exampleTransport(options),
    crypto,
    (envelope) => {
      current();
      validateExampleEnvelope(binding, envelope);

      return vault.readEnvelope(envelope, false);
    },
    minimumEpoch,
  );
}

function exampleTransport(options: TransportOptions): ReplicaTransport {
  const { api, path } = options;

  return {
    async pull(head, signal) {
      const body = { protocol: 1 as const, head, limit: 100 };

      const registry = options.registry();

      if (!registry) {
        throw new VaultError('unavailable');
      }

      if (!registry.objectBackup) {
        return api.vault(`${path}/sync/pull`, { protocol: body.protocol, head }, signal);
      }

      const authorization = await signedSyncAction(options, registry, (csrf) => syncReadBody(body, csrf), signal);

      return api.vault(`${path}/sync/pull`, { ...body, authorization }, signal);
    },
    push: (value, signal) => api.vault(`${path}/sync/push`, value, signal),
  };
}

type SyncSigner = Pick<TransportOptions, 'session' | 'crypto' | 'custody' | 'binding'>;

async function signedSyncAction(
  { session, crypto, custody, binding }: SyncSigner,
  registry: { key: WrappingContext['key']; epoch: number },
  body: (csrf: string) => unknown,
  signal: AbortSignal,
) {
  if (!custody.ready || registry.key.generation !== binding.key.generation) {
    throw new VaultError('recovery-required');
  }

  const csrf = await session.token();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body(csrf))));

  signal.throwIfAborted();

  const proof = await custody.sign({
    key: binding.key,
    deviceId: binding.deviceId,
    epoch: registry.epoch,
    operationId: createOperationId(crypto),
    action: 'sync',
    bodyHash: encodeBytes(new Uint8Array(digest)),
  });

  signal.throwIfAborted();

  return proof;
}
