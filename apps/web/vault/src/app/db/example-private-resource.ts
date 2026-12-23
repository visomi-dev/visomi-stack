/* eslint-disable max-lines -- The vault open and sync lifecycle owns the completion of its phase timer. */
import type { IndexedDbReplicaStorage } from '@visomi-stack/web-frontend-db/storage';
import { DOCUMENT } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { DestroyRef, Service, computed, effect, inject, signal } from '@angular/core';
import { type SyncReplica, replicaId, type DeviceCustody } from '@visomi-stack/web-frontend-db';
import { VaultError, type DataEnvelope, type WrappingContext } from '@visomi-stack/shared-db';

import { vaultCeremony, vaultPhase } from '../observability/vault-activity';
import { ClientDatabase } from '../shared/db/database';
import { VaultSession } from '../shared/vault/vault-session';
import { openLocalVault } from '../shared/vault/local-unlock';

import { exampleLocalKey, examplePrivatePath } from './example-contracts';
import type { ExampleTarget } from './example-contracts';
import {
  exampleReplica,
  prepareSyncWrite,
  pullExamplePages,
  watchSync,
  synchronizeExampleReplica,
  acceptSynchronizedReplica,
  displayExampleEnvelope,
  readLocalNote,
  finishLocalOpen,
  type OpenMode,
} from './example-transport';
import { ExampleRecoverySetup } from './example-recovery-setup';
import { isSyncConflict } from './example-sync-conflict';
import { initializeExampleVault, pinInitializedVault } from './example-vault-enrollment';
import {
  installScopeHistory,
  readVaultMembership,
  refreshWhileOnline,
  updateVaultMembership,
  wasBudgetRotated,
  type AccessDecision,
  type CheckedMembership,
  type ExampleRoster,
  type VaultAccessView,
} from './example-membership';

import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import {
  BrowserTelemetry,
  activityFailure,
  measureFlow,
} from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import type { VaultTemperature } from '@visomi-stack/web-shared-observability';

export type { ExampleTarget } from './example-contracts';

type RestoreOptions = Pick<
  Parameters<typeof openLocalVault>[0],
  'pin' | 'ownerId' | 'allowPasskey' | 'method' | 'ceremony'
> & {
  abortSignal: AbortSignal;
};

/** Synthetic consumer of the common protocol. Its manifest is fixed in code, independent of a cloud response. */
@Service({ autoProvided: false })
export class ExamplePrivateResource {
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });
  private readonly api = inject(DatabaseHttp);
  private readonly auth = inject(AuthHttp);
  private readonly database = inject(ClientDatabase);
  private readonly session = inject(Session);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly backupPage = inject(ActivatedRoute, { optional: true })?.snapshot.data['backedSample'] === true;

  private readonly pendingState = signal(false);
  private readonly synchronizedState = signal(false);
  private readonly conflictState = signal(false);
  private readonly verifiedCursorState = signal<number | null>(null);
  private readonly membershipState = signal<VaultAccessView | null>(null);
  private readonly verifyingUnlock = signal(false);
  private readonly generationUpdateState = signal(false);
  private readonly writerReadOnlyState = signal(true);

  readonly vault = inject(VaultSession);

  private readonly cleanup = this.destroyRef.onDestroy(() => {
    this.close();
    this.vault.release();
  });

  private storage: IndexedDbReplicaStorage | undefined;
  private replica: SyncReplica | undefined;
  private custody: DeviceCustody | undefined;
  private binding: WrappingContext | undefined;
  private controller = new AbortController();
  private target: ExampleTarget | undefined;
  private version = 0;
  private firstSync?: ReturnType<typeof vaultPhase>;
  private temperature?: VaultTemperature;
  private openingRegistry: ExampleRoster | undefined;

  readonly ready = computed(() => this.vault.ready() && !this.generationUpdateState() && !this.verifyingUnlock());

  readonly recovery = new ExampleRecoverySetup(
    this.api,
    this.vault,
    this.database,
    () => this.document.defaultView?.sessionStorage,
  );
  readonly pending = this.pendingState.asReadonly();
  readonly synchronized = this.synchronizedState.asReadonly();
  readonly conflict = this.conflictState.asReadonly();
  readonly verifiedCursor = this.verifiedCursorState.asReadonly();
  readonly membership = this.membershipState.asReadonly();
  readonly writerReadOnly = this.writerReadOnlyState.asReadonly();

  async enrollWithMethod(target: ExampleTarget, method?: WrappingContext['method'], oldId?: string) {
    const access = this.active(target);

    this.vault.requirePrimary(access.binding);

    const path = examplePrivatePath(target);
    const committed = await this.recovery.enroll(path, access, method);

    this.current(access.signal);

    // The new membership epoch invalidates the writer pin even if no realtime hint arrives.
    this.writerReadOnlyState.set(true);

    const { registry } = await this.refreshMembership(target, committed);

    if (oldId) {
      const replaced = await updateVaultMembership(
        this.api,
        path,
        this.active(target),
        {
          recoveryReplacement: {
            oldId,
            newId: committed.recoveryDeviceId,
            checkpoint: committed.verified.head.pin.checkpoint,
          },
        },
        (latest) => this.refreshMembership(target, latest),
      );

      this.openingRegistry = this.ready() ? replaced : undefined;
      this.recovery.status.replaceReady();
    } else {
      this.openingRegistry = registry;
    }

    if (this.ready()) {
      await this.synchronize(target, false);
    }
  }

  async watchProof(target: ExampleTarget) {
    const registry = this.membershipState()?.registry;

    return registry && watchSync(this.session, this.active(target), registry);
  }

  unlock(
    target: ExampleTarget,
    rpId: string,
    initialize: boolean,
    pin?: Uint8Array,
    options?: { mode?: OpenMode; method?: WrappingContext['method'] },
  ): Promise<void> {
    return measureFlow(this.telemetry, 'vault_unlock', () => this.open(target, rpId, initialize, pin, options));
  }

  async save(target: ExampleTarget, value: string): Promise<void> {
    if (this.writerReadOnly()) {
      throw new VaultError('writer-sync-required');
    }

    if (this.membershipState()?.registry.phase === 'rotating') {
      throw new VaultError('unavailable');
    }

    const { storage, replica, id, signal: abortSignal } = this.active(target);
    const pending = await storage.pending(id);

    this.current(abortSignal);

    if (pending) {
      throw new VaultError('revision-conflict');
    }

    const prepared = await this.withWriter(async () => {
      const write = await this.prepare(target, value);

      this.current(abortSignal);

      await replica.enqueue(write);

      return write;
    });

    this.current(abortSignal);

    await this.vault.readEnvelope(prepared.envelope);

    this.current(abortSignal);

    this.pendingState.set(true);
    this.synchronizedState.set(false);
  }

  async keepPending(target: ExampleTarget): Promise<void> {
    const { registry } = await this.refreshMembership(target);

    await this.replacePending(target, true);

    this.openingRegistry = registry;

    await this.synchronize(target);
  }

  async useSynchronized(target: ExampleTarget): Promise<void> {
    await this.refreshMembership(target);

    const access = this.active(target);
    const envelope = await acceptSynchronizedReplica(
      access,
      target.objectId,
      this.backupPage,
      () => this.current(access.signal),
      (value) => this.show(value, target),
    );

    if (!envelope) {
      this.vault.clearDisplay();
    }

    this.current(access.signal);
    this.conflictState.set(false);
    this.pendingState.set(false);
    this.synchronizedState.set(true);
  }

  async synchronize(target: ExampleTarget, flush = true, allowPasskey = false): Promise<void> {
    const openingRegistry = this.openingRegistry;

    this.openingRegistry = undefined;

    const { registry } = await (openingRegistry
      ? { registry: openingRegistry }
      : this.refreshMembership(target, undefined, allowPasskey));

    if (registry.phase === 'rotating') {
      return;
    }

    try {
      await this.syncReplica(target, flush);
    } catch (error) {
      if (!(error instanceof VaultError) || error.code !== 'nonce-budget-exhausted') {
        throw error;
      }

      this.writerReadOnlyState.set(true);
      const context = this.active(target);

      this.vault.requirePrimary(context.binding);

      await updateVaultMembership(
        this.api,
        examplePrivatePath(target),
        context,
        { budgetGeneration: registry.key.generation },
        (committed) => this.refreshMembership(target, committed),
      );

      // Passkey custody can need the existing explicit unlock ceremony to install the signed delivery.
      if (this.ready()) {
        await this.syncReplica(target, true);
      }
    }
  }

  close(): void {
    this.finishFirstSync('cancelled');
    this.temperature = undefined;
    this.conflictState.set(false);
    this.controller.abort();
    this.controller = new AbortController();
    this.replica?.stop();
    this.replica = undefined;
    this.storage?.close();
    this.storage = undefined;
    this.custody = undefined;
    this.binding = undefined;
    this.target = undefined;
    this.pendingState.set(false);
    this.synchronizedState.set(false);
    this.verifiedCursorState.set(null);
    this.membershipState.set(null);
    this.generationUpdateState.set(false);
    this.verifyingUnlock.set(false);
    this.openingRegistry = undefined;
    this.writerReadOnlyState.set(true);
  }

  async resume(target: ExampleTarget, rpId: string, deferServer = false): Promise<void> {
    this.close();
    const abortSignal = this.controller.signal;

    const firstSync = vaultPhase(this.telemetry, 'first_verified_sync');

    this.version = this.session.operationVersion();

    const binding = await this.vault.localLatestBinding(exampleLocalKey(target));

    this.current(abortSignal);

    if (!binding || !this.vault.canResume(binding)) {
      return;
    }

    this.firstSync = firstSync;
    this.temperature = 'warm';
    this.target = { ...target };

    await this.restoreLocal(target, rpId, {
      pin: undefined,
      ownerId: binding.ownerId,
      abortSignal: this.controller.signal,
    });

    return deferServer ? undefined : this.refreshOnOpen(target);
  }

  async changeAccess(target: ExampleTarget, decision: AccessDecision): Promise<void> {
    const context = this.active(target);

    this.vault.requirePrimary(context.binding);
    const path = examplePrivatePath(target);

    const refresh = (committed?: CheckedMembership) => this.refreshMembership(target, committed);

    const registry = await updateVaultMembership(this.api, path, context, decision, refresh);

    this.openingRegistry = this.ready() ? registry : undefined;
  }

  private async replacePending(target: ExampleTarget, allowChangedRevision: boolean): Promise<void> {
    const { storage, replica, id, signal: abortSignal } = this.active(target);
    const pending = await storage.pending(id);

    this.current(abortSignal);

    if (pending?.envelope.context.objectId !== target.objectId) {
      throw new VaultError('revision-conflict');
    }

    await pullExamplePages(replica, this.backupPage, () => this.current(abortSignal));

    this.current(abortSignal);

    await replica.requireWriter();

    this.current(abortSignal);
    this.writerReadOnlyState.set(false);

    if (!allowChangedRevision) {
      const needsRebase = await storage.requiresRebase(id, pending.operationId);

      this.current(abortSignal);

      if (needsRebase) {
        this.conflictState.set(true);

        throw new VaultError('revision-conflict');
      }

      const seen = await storage.pendingSeen(id, pending.operationId);

      if (seen) {
        this.current(abortSignal);

        await storage.acknowledged(id, pending.operationId);

        return;
      }
    }

    await this.show(pending.envelope, target);

    await this.withWriter(async () => {
      const replacement = await this.prepare(
        target,
        this.vault.plaintext(),
        allowChangedRevision ? undefined : pending.expectedRevision,
      );

      this.current(abortSignal);

      await replica.resolve(pending.operationId, replacement, !allowChangedRevision);
    });

    this.current(abortSignal);

    this.conflictState.set(false);
  }

  private async syncReplica(target: ExampleTarget, flush: boolean): Promise<void> {
    const access = this.active(target);
    const membership = this.membershipState()?.verified;
    const pending = await (flush && access.storage.pending(access.id));

    this.current(access.signal);

    if (
      pending &&
      membership &&
      pending.envelope.context.key.generation < access.binding.key.generation &&
      wasBudgetRotated(membership, pending.envelope.context.key.generation)
    ) {
      await this.replacePending(target, false);
    }

    const result = await this.withWriter(async () => {
      const outcome = await synchronizeExampleReplica({
        access,
        objectId: target.objectId,
        flush,
        reconcile: this.writerReadOnly() || !this.backupPage,
        backed: this.backupPage,
        current: () => this.current(access.signal),
        onPending: (envelope) => this.observePending(access.binding, envelope),
        onConflict: () => this.conflictState.set(true),
      });

      await access.replica.requireWriter();

      this.current(access.signal);
      this.writerReadOnlyState.set(false);

      return outcome;
    });

    if (!result.synced) {
      if (result.envelope) {
        await this.show(result.envelope, target);
      }

      return;
    }

    this.verifiedCursorState.set(result.cursor);

    if (result.envelope) {
      await this.show(result.envelope, target);
    } else {
      this.vault.clearDisplay();
    }

    this.pendingState.set(false);
    this.synchronizedState.set(true);
    this.conflictState.set(false);
    this.finishFirstSync('success');
  }

  private async open(
    target: ExampleTarget,
    rpId: string,
    initialize: boolean,
    pin?: Uint8Array,
    { mode = 'sync', method }: { mode?: OpenMode; method?: WrappingContext['method'] } = {},
  ) {
    const updateRequired = this.generationUpdateState();

    this.close();
    this.generationUpdateState.set(updateRequired);
    this.vault.release();
    const abortSignal = this.controller.signal;

    const ceremony = this.telemetry ? vaultCeremony(this.telemetry) : undefined;
    const firstSync = vaultPhase(this.telemetry, 'first_verified_sync');

    this.firstSync = firstSync;

    try {
      await this.openResource(target, rpId, initialize, pin, { mode, method, abortSignal, ceremony });
    } catch (error) {
      if (this.firstSync === firstSync) {
        this.finishFirstSync(activityFailure(error, abortSignal));
      }

      throw error;
    }
  }

  private async openResource(
    target: ExampleTarget,
    rpId: string,
    initialize: boolean,
    pin: Uint8Array | undefined,
    {
      mode,
      method,
      abortSignal,
      ceremony,
    }: {
      mode: OpenMode;
      method?: WrappingContext['method'];
      abortSignal: AbortSignal;
      ceremony?: ReturnType<typeof vaultCeremony>;
    },
  ): Promise<void> {
    this.target = { ...target };
    this.version = this.session.operationVersion();
    const view = this.document.defaultView;
    const ownerId = this.session.user()?.id;

    if (!view || !ownerId || !this.session.full()) {
      throw new VaultError('unavailable');
    }

    if (!initialize) {
      this.verifyingUnlock.set(Boolean(method));

      try {
        await this.restoreLocal(target, rpId, {
          pin,
          ownerId,
          abortSignal,
          allowPasskey: mode === 'verify' || !pin,
          method,
          ceremony,
        });

        await finishLocalOpen(mode, pin, {
          sync: () => this.synchronize(target, false, true),
          verify: () => this.refreshOnOpen(target, Boolean(pin), !pin),
        });
      } finally {
        if (!abortSignal.aborted) {
          this.verifyingUnlock.set(false);
        }
      }

      return;
    }

    const setupSignal = AbortSignal.any([abortSignal, this.session.cancellation(), this.vault.cancellation()]);
    const currentSetup = () => {
      setupSignal.throwIfAborted();
      this.current(abortSignal);
    };
    const { binding, custody, registry, anchor } = await initializeExampleVault({
      path: examplePrivatePath(target),
      target,
      view,
      ownerId,
      rpId,
      pin,
      api: this.api,
      auth: this.auth,
      vault: this.vault,
      backedSample: this.backupPage,
      ceremony,
      recovery: this.recovery,
      signal: setupSignal,
      current: currentSetup,
    });
    const { storage, verified } = await pinInitializedVault({
      database: this.database,
      vault: this.vault,
      ownerId,
      target,
      binding,
      custody,
      registry,
      anchor,
      abortSignal: setupSignal,
      current: currentSetup,
    });

    this.temperature = 'cold';
    this.selectReplica(target, binding, custody, storage, registry.epoch);
    this.membershipState.set({ registry, verified, deviceId: binding.deviceId });
    this.openingRegistry = registry;

    if (!this.backupPage) {
      await this.synchronize(target, false);
    }
  }

  private finishFirstSync(outcome: Parameters<ReturnType<typeof vaultPhase>>[0]): void {
    const finish = this.firstSync;

    this.firstSync = undefined;
    finish?.(outcome, this.temperature);
  }

  private observePending(binding: WrappingContext, envelope?: DataEnvelope): void {
    this.pendingState.set(Boolean(envelope));

    if (envelope && envelope.context.key.generation < binding.key.generation) {
      this.vault.requirePrimary(binding);
    }
  }

  private rejectAlternate(error: unknown, abortSignal: AbortSignal): void {
    const binding = this.binding;

    if (abortSignal.aborted || !binding || !(error instanceof VaultError) || error.code !== 'primary-required') {
      return;
    }

    this.vault.lockContext(binding);
    this.replica?.stop();
    this.generationUpdateState.set(true);
  }

  private async refreshOnOpen(target: ExampleTarget, pin = false, allowPasskey = false) {
    const { id, storage } = this.active(target);
    const retained = await (this.backupPage && pin && storage.hasVerifiedControl(id));

    return refreshWhileOnline(async () => {
      const { registry } = await this.refreshMembership(target, undefined, allowPasskey);

      this.openingRegistry = registry;
    }, Boolean(retained));
  }

  private async refreshMembership(target: ExampleTarget, committed?: CheckedMembership, allowPasskey = false) {
    this.openingRegistry = undefined;
    const { binding, storage, id, signal: abortSignal, custody } = this.active(target);
    const path = examplePrivatePath(target);
    const access = await readVaultMembership(
      this.api,
      this.vault,
      path,
      { binding, storage, signal: abortSignal, custody },
      { expected: exampleLocalKey(target), committed, allowPasskey },
    ).catch((error: unknown) => {
      this.current(abortSignal);

      const code = error instanceof VaultError ? error.code : undefined;

      this.rejectAlternate(error, abortSignal);
      const unlockRequired = code === 'unlock-to-update';
      const passkeyCancelled = allowPasskey && code === 'cancelled';

      if (unlockRequired || passkeyCancelled) {
        this.replica?.stop();
        this.generationUpdateState.set(true);

        if (committed && unlockRequired) {
          return { ...committed, deferred: true as const };
        }
      }

      throw error;
    });

    if ('deferred' in access) {
      return access;
    }

    const { registry, verified } = access;

    this.current(abortSignal);
    this.recovery.status.resume(path, binding.ownerId);
    this.recovery.status.confirm(path, binding.ownerId, access);

    if (!access.binding) {
      this.vault.lockContext(binding);
      this.close();

      const enrolled = registry.devices.some((device) => device.id === binding.deviceId);

      throw new VaultError(enrolled ? 'recovery-required' : 'device-approval-required');
    }

    this.binding = access.binding;

    if (access.grants && this.vault.openedWithPrimary(access.binding)) {
      await installScopeHistory(this.vault, access.binding, custody, access.grants);
    }

    await storage.advanceControl(id, { epoch: registry.epoch, generation: registry.key.generation });

    this.current(abortSignal);

    if (access.binding !== binding) {
      this.selectReplica(target, access.binding, custody, storage, registry.epoch);
    }

    this.membershipState.set({ registry, verified, deviceId: access.binding.deviceId });
    this.generationUpdateState.set(false);

    return { registry, verified };
  }

  /** Open retained local state before checking for a newer signed generation. */
  private async restoreLocal(
    target: ExampleTarget,
    rpId: string,
    { abortSignal, ...options }: RestoreOptions,
  ): Promise<void> {
    const {
      binding: local,
      custody,
      storage,
      pinned,
      temperature,
    } = await openLocalVault({
      vault: this.vault,
      database: this.database,
      key: exampleLocalKey(target),
      view: this.document.defaultView,
      rpId,
      ...options,
      signal: abortSignal,
      current: () => this.current(abortSignal),
    });

    this.temperature = temperature;
    const id = replicaId(local.ownerId, local.key, exampleLocalKey(target).scope);

    this.selectReplica(target, local, custody, storage, pinned.epoch);

    const { envelope, pending } = await readLocalNote(storage, id, target.objectId);

    this.current(abortSignal);
    this.pendingState.set(pending);

    if (
      envelope &&
      (pinned.generation <= local.key.generation || envelope.context.key.generation <= local.key.generation)
    ) {
      await this.show(envelope, target);
    }

    this.current(abortSignal);
    this.verifiedCursorState.set(this.backupPage && pinned.cursor > 0 ? pinned.cursor : null);
  }

  private selectReplica(
    target: ExampleTarget,
    binding: WrappingContext,
    custody: DeviceCustody,
    storage: IndexedDbReplicaStorage,
    minimumEpoch: number,
  ) {
    const abortSignal = this.controller.signal;

    this.binding = binding;
    this.custody = custody;
    this.storage = storage;
    this.replica?.stop();
    this.vault.writer().begin(binding);
    this.writerReadOnlyState.set(true);
    this.replica = exampleReplica({
      api: this.api,
      session: this.session,
      path: examplePrivatePath(target),
      target: exampleLocalKey(target).scope,
      crypto: this.document.defaultView!.crypto,
      custody,
      binding,
      storage,
      vault: this.vault,
      registry: () => this.membershipState()?.registry,
      membership: () => this.membershipState()?.verified,
      minimumEpoch,
      current: () => this.current(abortSignal),
    });
  }

  private async prepare(target: ExampleTarget, value: string, expectedRevision?: number) {
    const context = this.active(target);
    const current = () => this.current(context.signal);
    const preparation = prepareSyncWrite(context, this.vault, target.objectId, value, { current, expectedRevision });
    const write = await preparation.catch((error: unknown) => {
      if (isSyncConflict(error)) {
        this.conflictState.set(true);
      }

      throw error;
    });

    current();

    if (!this.ready()) {
      throw new VaultError('stale-operation');
    }

    return write;
  }

  private async withWriter<T>(work: () => Promise<T>): Promise<T> {
    const replica = this.replica;

    try {
      const value = await work();

      return value;
    } catch (error) {
      if (replica === this.replica && error instanceof VaultError && error.code === 'writer-sync-required') {
        this.writerReadOnlyState.set(true);
      }

      throw error;
    }
  }

  private async show(envelope: DataEnvelope, target: ExampleTarget): Promise<void> {
    const { binding, target: scope, signal: abortSignal } = this.active(target);

    try {
      await displayExampleEnvelope(this.vault, binding, scope, target.objectId, envelope);
    } catch (error) {
      this.rejectAlternate(error, abortSignal);

      throw error;
    }

    this.current(abortSignal);
  }

  private active(target: ExampleTarget) {
    const storage = this.storage;
    const replica = this.replica;
    const binding = this.binding;
    const custody = this.custody;
    const view = this.document.defaultView;

    if (
      !storage ||
      !replica ||
      !binding ||
      !custody ||
      !view ||
      !this.vault.ready() ||
      !this.session.full() ||
      this.session.user()?.id !== binding.ownerId
    ) {
      throw new VaultError('locked');
    }

    this.current(this.controller.signal);

    if (
      target.tenantId !== this.target?.tenantId ||
      target.scopeId !== this.target.scopeId ||
      target.objectId !== this.target.objectId
    ) {
      throw new VaultError('stale-operation');
    }

    const scope = exampleLocalKey(target).scope;

    return {
      storage,
      replica,
      binding,
      custody,
      view,
      signal: this.controller.signal,
      target: scope,
      id: replicaId(binding.ownerId, binding.key, scope),
    };
  }

  private current(abortSignal: AbortSignal): void {
    if (
      abortSignal.aborted ||
      abortSignal !== this.controller.signal ||
      !this.session.full() ||
      this.session.operationVersion() !== this.version
    ) {
      throw new VaultError('stale-operation');
    }
  }

  private readonly accountChanged = effect(() => {
    this.session.operationVersion();
    const ready = this.vault.ready();

    if (!this.session.full() || (this.binding && !ready)) {
      this.close();
    }
  });
}
