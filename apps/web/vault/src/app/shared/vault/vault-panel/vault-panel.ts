import { Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { VaultError, type DataContext, type DataEnvelope, type WrappingContext } from '@visomi-stack/shared-db';

import { VaultSession } from '../vault-session';
import { vaultErrorCode, vaultMessage } from '../vault-messages';

import {
  Button,
  BusyButton,
  Field,
  PinInput,
  Heading,
  Text,
  Textarea,
  Skeleton,
} from '@visomi-stack/web-angular/app/ui';

/** Consumers supply a configured scope and an explicit local unlock binding. */
@Component({
  selector: 'app-vault-panel',
  imports: [PinInput, Button, BusyButton, Field, Heading, Text, Textarea, Skeleton],
  providers: [VaultSession],
  templateUrl: './vault-panel.html',
})
export class VaultPanel {
  private readonly destroyRef = inject(DestroyRef);

  private readonly latest = signal<DataContext | null>(null);
  private readonly unlocked = signal<string | null>(null);

  readonly binding = input.required<WrappingContext>();
  readonly context = input.required<DataContext>();
  readonly rpId = input.required<string>({ alias: 'rp-id' });
  private readonly selection = computed(() => JSON.stringify([this.binding(), this.context(), this.rpId()]));

  readonly vault = inject(VaultSession);
  private readonly selected = computed(
    () => this.unlocked() === this.selection() && this.vault.isSelected(this.binding()),
  );

  private readonly cleanup = this.destroyRef.onDestroy(() => this.invalidate(true));

  private epoch = 0;

  protected readonly pending = signal<'unlock' | 'initialize' | 'save' | 'read' | null>(null);

  readonly allowInitialize = input(false, { alias: 'allow-initialize' });
  readonly saved = output<DataEnvelope>();
  readonly initialized = output<void>();
  readonly sample = input<string>();

  readonly editor = signal('');
  readonly pinDraft = signal('');
  readonly pinConfirmation = signal('');
  readonly notice = signal('');

  readonly busy = computed(() => this.pending() !== null);
  readonly status = computed(() => vaultMessage(this.selected() ? this.vault.state() : 'locked'));
  readonly ready = computed(() => this.selected() && this.vault.ready());
  readonly controlId = computed(() => `vault-${this.context().objectId}`);

  async unlock(initialize = false): Promise<void> {
    if (initialize && !this.allowInitialize()) {
      return;
    }

    await this.run(initialize ? 'initialize' : 'unlock', async (current) => {
      const pin = this.binding().method === 'pin-argon2id' ? new TextEncoder().encode(this.pinDraft()) : undefined;
      const confirmation = this.pinConfirmation();

      this.pinDraft.set('');
      this.pinConfirmation.set('');

      try {
        if (pin && initialize && new TextDecoder().decode(pin) !== confirmation) {
          throw new VaultError('pin-invalid');
        }

        await (pin
          ? this.vault.connect(this.binding(), this.rpId(), initialize, { pin })
          : this.vault.connect(this.binding(), this.rpId(), initialize));

        current();

        const sample = this.sample();

        if (initialize && sample !== undefined) {
          await this.vault.seal(this.context(), sample);

          current();
        }

        this.unlocked.set(this.selection());

        if (initialize) {
          this.initialized.emit();
        }
      } finally {
        pin?.fill(0);
      }
    });
  }

  async save(): Promise<void> {
    await this.run('save', async (current) => {
      this.requireReady();
      const latest = this.latest();
      const context = latest ? { ...latest, revision: latest.revision + 1 } : this.context();
      const envelope = await this.vault.seal(context, this.editor());

      current();
      this.latest.set(envelope.context);
      this.editor.set('');
      this.saved.emit(envelope);
      current();
      this.notice.set(
        $localize`:@@vaultSaved:The encrypted change is stored on this device. Synchronization is a separate operation.`,
      );
    });
  }

  async read(): Promise<void> {
    await this.run('read', async (current) => {
      this.requireReady();

      await this.vault.read(this.latest() ?? this.context());

      current();
    });
  }

  lock(): void {
    this.invalidate(false, true);
  }

  protected changePin(value: string): void {
    this.pinDraft.set(value);
  }

  protected changePinConfirmation(value: string): void {
    this.pinConfirmation.set(value);
  }

  protected editPrivateText(value: string): void {
    this.editor.set(value);
  }

  private requireReady(): void {
    if (!this.ready()) {
      throw new VaultError('locked');
    }
  }

  private invalidate(clearRevision: boolean, broadcast = false): void {
    this.epoch++;
    this.unlocked.set(null);
    this.editor.set('');
    this.pinDraft.set('');
    this.pinConfirmation.set('');
    this.notice.set('');
    this.pending.set(null);

    if (clearRevision) {
      this.latest.set(null);
    }

    this.vault.lock(broadcast);
  }

  private async run(
    operation: NonNullable<ReturnType<typeof this.pending>>,
    work: (current: () => void) => Promise<void>,
  ): Promise<void> {
    if (this.busy()) {
      return;
    }

    const epoch = this.epoch;
    const selection = this.selection();
    const valid = () => !this.destroyRef.destroyed && epoch === this.epoch && selection === this.selection();
    const current = () => {
      if (!valid()) {
        throw new VaultError('stale-operation');
      }
    };

    this.pending.set(operation);
    this.notice.set('');

    try {
      current();

      await work(current);
    } catch (error) {
      if (!valid()) {
        return;
      }

      this.notice.set(vaultMessage(vaultErrorCode(error)));
    } finally {
      if (valid()) {
        this.pending.set(null);
      }
    }
  }

  private readonly clearLockedEditor = effect(() => {
    if (this.ready()) {
      return;
    }

    this.editor.set('');
    this.notice.set('');
  });

  private readonly scopeChanged = effect(() => {
    this.selection();
    untracked(() => this.invalidate(true));
  });
}
