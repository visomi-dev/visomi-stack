import { DOCUMENT } from '@angular/common';
import { DestroyRef, Service, computed, effect, inject, signal } from '@angular/core';
import { type BrowserVault, type DeviceCustody, PinUnlock, WebCryptoDevices } from '@visomi-stack/web-frontend-db';
import {
  VaultError,
  keyDomainId,
  wrappingAad,
  type DataContext,
  type DataEnvelope,
  type DeliveryBinding,
  type VaultState,
  type VaultUnlock,
  type WrappingContext,
  type KeyDomain,
} from '@visomi-stack/shared-db';

import { ClientDatabase } from '../db/database';

import { custodyId, latestBindings } from './vault-bindings';
import { devicePrfUnlock, openBrowserScope, openDeviceCustody, requireVaultView } from './local-unlock';
import { AlternateEnrollment, alternateGenerationIsCurrent, openAlternateDevice } from './local-alternate';
import { readVaultBinding, readVaultText, writeVaultText, type ReadVaultBinding } from './vault-session-io';
import { watchVaultActivity } from './vault-auto-lock';

import { Session } from '@visomi-stack/web-angular/app/auth/session/session';

/** Browser-only key custody bound to the current cloud account, never an automatic login side effect. */
@Service()
export class VaultSession {
  private readonly session = inject(Session);
  private readonly database = inject(ClientDatabase);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);

  private readonly revision = signal(0);
  private readonly selected = signal<{ id: string; version: number; ownerId: string } | null>(null);
  private readonly phase = signal<VaultState>('locked');
  private readonly cleartext = signal('');
  private readonly catalog = signal<WrappingContext[]>([]);

  private readonly scopes = new Map<string, BrowserVault>();
  private readonly devices = new Map<string, DeviceCustody>();
  private readonly openCustody = computed(() => {
    this.revision();

    return (
      [...this.scopes.values()].some((vault) => vault.state === 'ready') ||
      [...this.devices.values()].some((device) => device.ready)
    );
  });

  private readonly alternateScopes = new Map<string, 'opening' | 'ready'>();
  private readonly bindings = new Map<string, WrappingContext>();
  private readonly cleanup = this.destroyRef.onDestroy(() => this.dispose(false));
  private readonly enrollment = new AlternateEnrollment();

  private observedVersion = this.session.operationVersion();
  private epoch = 0;
  private locked = new AbortController();
  private removeCancellation: (() => void) | undefined;

  readonly state = computed<VaultState>(() => {
    const selection = this.selected();

    this.revision();

    return selection &&
      this.session.full() &&
      selection.ownerId === this.session.user()?.id &&
      selection.version === this.session.operationVersion()
      ? this.phase()
      : 'locked';
  });
  readonly ready = computed(() => this.state() === 'ready');
  readonly plaintext = computed(() => (this.ready() ? this.cleartext() : ''));
  readonly knownBindings = computed(() =>
    this.session.full() && this.observedVersion === this.session.operationVersion()
      ? this.catalog().filter((binding) => binding.ownerId === this.session.user()?.id)
      : [],
  );

  readonly writer = () => this.active().vault.writer;

  isSelected(context: WrappingContext): boolean {
    return this.selected()?.id === keyDomainId(context.ownerId, context.key);
  }

  clearDisplay(): void {
    this.cleartext.set('');
  }

  isOpen(context: WrappingContext): boolean {
    this.revision();
    const id = keyDomainId(context.ownerId, context.key);

    return (
      this.session.full() &&
      context.ownerId === this.session.user()?.id &&
      !this.session.cancellation().aborted &&
      this.observedVersion === this.session.operationVersion() &&
      Boolean(this.bindings.get(id) && wrappingAad(this.bindings.get(id)!) === wrappingAad(context)) &&
      this.scopes.get(id)?.state === 'ready'
    );
  }

  canResume(context: WrappingContext): boolean {
    return (
      this.isOpen(context) &&
      this.alternateScopes.get(keyDomainId(context.ownerId, context.key)) !== 'opening' &&
      this.devices.get(custodyId(context))?.ready === true
    );
  }

  openedWithPrimary(context: WrappingContext): boolean {
    return this.isOpen(context) && !this.alternateScopes.has(keyDomainId(context.ownerId, context.key));
  }

  requirePrimary(context: WrappingContext): void {
    const usable = this.canResume(context);

    if (!usable || !this.openedWithPrimary(context)) {
      throw new VaultError(usable ? 'primary-required' : 'locked');
    }
  }

  completeAlternate(binding: WrappingContext): void {
    const id = keyDomainId(binding.ownerId, binding.key);

    if (
      this.alternateScopes.get(id) !== 'opening' ||
      !this.devices.get(custodyId(binding))?.ready ||
      !this.resume(binding)
    ) {
      throw new VaultError('stale-operation');
    }

    this.alternateScopes.set(id, 'ready');
    this.revision.update((value) => value + 1);
  }

  cancellation(): AbortSignal {
    return this.locked.signal;
  }

  resume(context: WrappingContext): boolean {
    if (!this.isOpen(context)) {
      return false;
    }

    this.selected.set({
      id: keyDomainId(context.ownerId, context.key),
      version: this.session.operationVersion(),
      ownerId: context.ownerId,
    });

    this.phase.set('ready');
    this.clearDisplay();

    return true;
  }

  /** Cancel obsolete view work synchronously, keeping only fully unlocked custody in this account session. */
  release(): void {
    this.invalidate();
    this.selected.set(null);
    this.clearDisplay();
    this.phase.set('locked');
    for (const [id, vault] of this.scopes) {
      if (vault.state !== 'ready' || this.alternateScopes.get(id) === 'opening') {
        vault.lock(false);
      }
    }
    for (const device of this.devices.values()) {
      if (!device.ready) {
        device.lock();
      }
    }
  }

  deviceUnlock(binding: WrappingContext, rpId: string, abortSignal: AbortSignal, credentials?: CredentialsContainer) {
    const session = this.identity(binding.ownerId);
    const cancellation = AbortSignal.any([session.signal, abortSignal, this.locked.signal]);

    return devicePrfUnlock(this.document.defaultView, binding, rpId, cancellation, credentials);
  }

  connect(
    context: WrappingContext,
    rpId: string,
    initialize = false,
    { pin, unlock, initialKey }: { pin?: Uint8Array; unlock?: VaultUnlock; initialKey?: Uint8Array } = {},
  ): Promise<void> {
    return this.openBinding(context, rpId, { initialize, pin }, (vault) => {
      if (!initialize) {
        return vault.unlock(context, unlock);
      }

      return initialKey ? vault.install(context, initialKey, unlock) : vault.initialize(context, unlock);
    });
  }

  openAlternate(
    primary: WrappingContext,
    binding: WrappingContext,
    rpId: string,
    abortSignal: AbortSignal,
    options: { pin?: Uint8Array; credentials?: CredentialsContainer } = {},
  ): Promise<DeviceCustody> {
    return openAlternateDevice(this, {
      primary,
      binding,
      rpId,
      ...options,
      signal: AbortSignal.any([abortSignal, this.locked.signal, this.session.cancellation()]),
    });
  }

  connectAlternate(primary: WrappingContext, binding: WrappingContext, rpId: string, unlock: VaultUnlock) {
    this.devices.get(custodyId(primary))?.lock();

    return this.openBinding(primary, rpId, { alternate: binding }, (vault) =>
      vault.unlockLocalAlternate(primary, binding, unlock),
    );
  }

  async enrollAlternate(primary: WrappingContext, rpId: string, abortSignal: AbortSignal, pin?: Uint8Array) {
    this.requirePrimary(primary);
    const session = this.identity(primary.ownerId);
    const epoch = this.epoch;
    const vault = this.scopes.get(keyDomainId(primary.ownerId, primary.key))!;

    await this.enrollment.run(vault, this.database, primary, {
      view: this.document.defaultView,
      rpId,
      pin,
      signal: AbortSignal.any([session.signal, this.locked.signal, abortSignal]),
      current: () => this.current(epoch, session) && this.openedWithPrimary(primary),
    });
  }

  localAlternate(binding: WrappingContext): Promise<WrappingContext | undefined> {
    return this.readLocalBinding(async (storage) => {
      const current = await alternateGenerationIsCurrent(this.database, binding, this.session.cancellation());
      const pair = await (current ? storage.localPasskeys?.getPair(binding) : undefined);

      return pair?.resource.alternate;
    });
  }

  deliver(context: WrappingContext, recipient: DeliveryBinding, pin?: Uint8Array) {
    this.requirePrimary(context);

    return this.withSelected(context, (vault) =>
      vault.deliver(
        recipient,
        new WebCryptoDevices(this.document.defaultView!.crypto),
        pin ? new PinUnlock(async () => Uint8Array.from(pin)) : undefined,
      ),
    );
  }

  async withSelected<T>(context: WrappingContext, work: (vault: BrowserVault) => Promise<T>): Promise<T> {
    const { vault, session, epoch } = this.selectedScope(context);
    const result = await work(vault);

    if (!this.current(epoch, session)) {
      throw new VaultError('stale-operation');
    }

    return result;
  }

  async advanceGeneration(before: WrappingContext, after: WrappingContext, raw: Uint8Array, explicit = false) {
    const { vault, session, epoch } = this.selectedScope(before);

    this.requirePrimary(before);
    const previous = keyDomainId(before.ownerId, before.key);
    const next = keyDomainId(after.ownerId, after.key);

    await vault.advanceGeneration(after, raw, explicit);

    if (!this.current(epoch, session) || !this.isSelected(before)) {
      throw new VaultError('stale-operation');
    }

    this.scopes.delete(previous);
    this.bindings.delete(previous);
    this.alternateScopes.delete(previous);
    this.scopes.get(next)?.close(false);
    this.scopes.set(next, vault);
    this.bindings.set(next, after);
    this.alternateScopes.delete(next);
    this.selected.set({ id: next, version: session.version, ownerId: session.ownerId });
    this.catalog.update((current) => latestBindings(current, [after]));
    this.clearDisplay();
    this.revision.update((value) => value + 1);
  }

  /** Caller has verified the signed delivery with the independently trusted signer. */
  install(
    context: WrappingContext,
    rpId: string,
    raw: Uint8Array,
    pin?: Uint8Array,
    unlock?: Parameters<BrowserVault['install']>[2],
  ): Promise<void> {
    return this.openBinding(context, rpId, { initialize: true, pin }, (vault) => vault.install(context, raw, unlock));
  }

  seal(context: DataContext, value: string): Promise<DataEnvelope> {
    return this.encryptText(context, value, true);
  }

  async read(context: DataContext): Promise<void> {
    return this.readText((vault) => vault.open(context));
  }

  prepare(context: DataContext, value: string): Promise<DataEnvelope> {
    return this.encryptText(context, value, false);
  }

  async readEnvelope(envelope: DataEnvelope, display = true): Promise<void> {
    return this.readText((vault) => vault.decrypt(envelope.context, envelope), display);
  }

  localBinding(key: KeyDomain, localPasskey = false): Promise<WrappingContext | undefined> {
    return this.readLocalBinding((storage, ownerId) =>
      localPasskey ? storage.localPasskeys?.get(keyDomainId(ownerId, key)) : storage.getCurrentKey(ownerId, key),
    );
  }

  localLatestBinding(key: Omit<KeyDomain, 'generation'>): Promise<WrappingContext | undefined> {
    return this.readLocalBinding((storage, ownerId) => storage.getLatestKey(ownerId, key));
  }

  async device(
    binding: WrappingContext,
    rpId: string,
    provision: boolean | 'resume' = false,
    pin?: Uint8Array,
    unlock?: VaultUnlock | { primary: WrappingContext; binding: WrappingContext; unlock: VaultUnlock },
  ): Promise<DeviceCustody> {
    const session = this.identity(binding.ownerId);
    const epoch = this.epoch;
    const view = requireVaultView(this.document.defaultView, binding.origin);

    this.bindCancellation(session.signal);

    const device = await openDeviceCustody({
      devices: this.devices,
      id: custodyId(binding),
      binding,
      view,
      rpId,
      provision,
      pin,
      unlock,
      openStorage: () => this.openStorage(binding.ownerId, epoch, session),
    });

    if (!this.current(epoch, session)) {
      throw new VaultError('stale-operation');
    }

    this.revision.update((value) => value + 1);

    return device;
  }

  /** Failed local unlock affects only this binding; explicit lock/logout still closes every scope. */
  lockContext(context: WrappingContext): void {
    const id = keyDomainId(context.ownerId, context.key);
    const binding = this.bindings.get(id);

    if (binding && wrappingAad(binding) !== wrappingAad(context)) {
      return;
    }

    this.invalidate();
    this.clearDisplay();

    if (this.selected()?.id === id) {
      this.selected.set(null);
      this.phase.set('locked');
    }

    this.scopes.get(id)?.lock(false);
    this.devices.get(custodyId(context))?.lock();
    this.revision.update((value) => value + 1);
  }

  lock(broadcast = true): void {
    this.invalidate();
    this.cleartext.set('');
    this.phase.set('locked');
    for (const vault of this.scopes.values()) {
      vault.lock(broadcast);
    }
    for (const device of this.devices.values()) {
      device.lock();
    }
  }

  private readText(work: (vault: BrowserVault) => Promise<Uint8Array>, display = true) {
    const { vault, epoch, session } = this.active();

    return readVaultText(work(vault), () => this.current(epoch, session), display ? this.cleartext.set : undefined);
  }

  private async encryptText(context: DataContext, value: string, store: boolean) {
    const { vault, epoch, session } = this.active();

    return writeVaultText(
      value,
      (bytes) => (store ? vault.seal(context, bytes) : vault.encrypt(context, bytes)),
      () => this.current(epoch, session),
    );
  }

  private async readLocalBinding(read: ReadVaultBinding): Promise<WrappingContext | undefined> {
    const ownerId = this.session.user()?.id;

    if (!ownerId) {
      throw new VaultError('locked');
    }

    const session = this.identity(ownerId);
    const epoch = this.epoch;

    return readVaultBinding({
      database: this.database,
      read,
      ownerId,
      signal: session.signal,
      browser: Boolean(this.document.defaultView),
      current: () => this.current(epoch, session),
    });
  }

  private async openBinding(
    context: WrappingContext,
    rpId: string,
    { initialize, pin, alternate }: { initialize?: boolean; pin?: Uint8Array; alternate?: WrappingContext },
    open: (vault: BrowserVault) => Promise<void>,
  ): Promise<void> {
    const session = this.identity(context.ownerId);
    const epoch = this.epoch;
    const view = requireVaultView(this.document.defaultView, context.origin);

    if (!['passkey-prf', 'pin-argon2id'].includes(context.method)) {
      throw new VaultError('unavailable');
    }

    if (!initialize && !alternate && this.openedWithPrimary(context) && this.resume(context)) {
      return;
    }

    this.bindCancellation(session.signal);
    const id = keyDomainId(context.ownerId, context.key);
    const vault = await openBrowserScope({
      scopes: this.scopes,
      id,
      context,
      view,
      rpId,
      pin,
      alternate,
      changedMethod:
        this.alternateScopes.has(id) !== Boolean(alternate) || this.bindings.get(id)?.method !== context.method,
      openStorage: () => this.openStorage(context.ownerId, epoch, session),
      onState: (created, state) => this.updateScopeState(created, state),
      onLock: this.lockNotice,
    });

    this.bindings.set(id, context);

    if (alternate) {
      this.alternateScopes.set(id, 'opening');
    } else {
      this.alternateScopes.delete(id);
    }

    this.selected.set({ id, version: session.version, ownerId: context.ownerId });
    this.cleartext.set('');

    await open(vault);

    if (!this.current(epoch, session)) {
      // lock/dispose already invalidated the SDK operation. Do not lock a newer unlock of this cached instance.
      throw new VaultError('stale-operation');
    }

    this.catalog.update((current) => latestBindings(current, [context]));
  }

  private updateScopeState(vault: BrowserVault, state: VaultState): void {
    if (![...this.scopes.values()].includes(vault)) {
      return;
    }

    this.cleartext.set('');
    const id = this.selected()?.id ?? '';
    const isPrimary = !this.alternateScopes.has(id);

    if (this.scopes.get(id) === vault && (state !== 'ready' || isPrimary)) {
      this.phase.set(state);
    }

    this.revision.update((value) => value + 1);
  }

  private async openStorage(ownerId: string, epoch: number, session: ReturnType<VaultSession['identity']>) {
    const storage = await this.database.vault(ownerId, session.signal);

    if (!this.current(epoch, session)) {
      storage.close();

      throw new VaultError('stale-operation');
    }

    return storage;
  }

  private identity(ownerId: string) {
    if (!this.session.full() || this.session.user()?.id !== ownerId || this.session.cancellation().aborted) {
      this.lock();

      throw new VaultError('locked');
    }

    return { ownerId, version: this.session.operationVersion(), signal: this.session.cancellation() };
  }

  private readonly lockNotice = (event: MessageEvent<unknown>) => event.data === 'lock' && this.lock(false);

  private selectedScope(context: WrappingContext) {
    if (!this.isSelected(context) || !this.canResume(context)) {
      throw new VaultError('locked');
    }

    return this.active();
  }

  private active() {
    const selected = this.selected();

    if (!selected || this.state() !== 'ready') {
      throw new VaultError('locked');
    }

    const session = this.identity(selected.ownerId);
    const vault = this.scopes.get(selected.id);

    if (!vault || session.version !== selected.version) {
      this.lock();

      throw new VaultError('locked');
    }

    return { vault, session, epoch: this.epoch };
  }

  private invalidate(): void {
    this.locked.abort();
    this.locked = new AbortController();
    this.epoch++;
  }

  private current(epoch: number, session: { ownerId: string; version: number; signal: AbortSignal }): boolean {
    return (
      epoch === this.epoch &&
      !session.signal.aborted &&
      this.session.full() &&
      session.ownerId === this.session.user()?.id &&
      session.version === this.session.operationVersion()
    );
  }

  private bindCancellation(abortSignal: AbortSignal): void {
    this.removeCancellation?.();
    const cancel = () => this.dispose();

    abortSignal.addEventListener('abort', cancel, { once: true });
    this.removeCancellation = () => abortSignal.removeEventListener('abort', cancel);
  }

  private dispose(broadcast = true): void {
    this.lock(broadcast);
    for (const vault of this.scopes.values()) {
      vault.close();
    }
    this.scopes.clear();
    this.bindings.clear();
    this.alternateScopes.clear();
    this.catalog.set([]);
    for (const device of this.devices.values()) {
      device.close();
    }
    this.devices.clear();
    this.removeCancellation?.();
    this.removeCancellation = undefined;
    this.selected.set(null);
  }

  private readonly idleLock = effect((cleanup) => {
    if (this.openCustody()) {
      cleanup(watchVaultActivity(this.document, () => this.lock(false)));
    }
  });

  private readonly sessionChanged = effect(() => {
    const version = this.session.operationVersion();
    const full = this.session.full();

    if (!(version !== this.observedVersion || !full)) {
      return;
    }

    this.observedVersion = version;
    this.dispose();
  });
}
