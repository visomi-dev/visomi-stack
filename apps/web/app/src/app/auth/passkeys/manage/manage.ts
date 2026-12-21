import { DatePipe } from '@angular/common';
import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { form, FormField, required, maxLength, disabled, submit } from '@angular/forms/signals';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Skeleton,
  Button,
  BusyButton,
  Heading,
  Text,
  Link,
  LinkButton,
  Field,
  Input,
  Card,
} from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { requiredMessage, focusInvalid } from '@visomi-stack/web-angular/app/auth/shared/form-errors';
import { Passkeys, type Passkey } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';

@Component({
  selector: 'app-manage-passkeys',
  imports: [
    Skeleton,
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Link,
    LinkButton,
    Field,
    Input,
    Card,
    FormField,
    RouterLink,
    AuthFeedback,
    DatePipe,
  ],
  providers: [Action, AuthHttp, Passkeys],
  templateUrl: './manage.html',
})
export class ManagePasskeys {
  private readonly api = inject(Passkeys);
  private readonly session = inject(Session);

  protected readonly navigation = inject(AuthNavigation);

  protected readonly loading = signal(true);

  readonly action = inject(Action);

  readonly keys = signal<Passkey[]>([]);
  readonly editing = signal<string | null>(null);
  readonly removing = signal<string | null>(null);
  readonly model = signal({ label: '' });
  readonly attempted = signal(false);

  readonly fields = form(this.model, (path) => {
    required(path.label, { message: requiredMessage });
    maxLength(path.label, 64);
    disabled(path, { when: () => this.action.busy() });
  });

  readonly nameLabel = $localize`:@@authPasskeyName:Passkey name`;
  readonly syncedLabel = $localize`:@@authPasskeySynced:Synced passkey`;
  readonly syncableLabel = $localize`:@@authPasskeySyncable:Syncable passkey`;
  readonly deviceBoundLabel = $localize`:@@authPasskeyDeviceBound:Device-bound passkey`;

  displayName(key: Passkey): string {
    if (key.labelIsCustom || key.label !== 'Passkey') {
      return key.label;
    }

    return key.providerName ?? this.kind(key);
  }

  kind(key: Passkey): string {
    if (key.backupState) {
      return this.syncedLabel;
    }

    return key.backupEligible ? this.syncableLabel : this.deviceBoundLabel;
  }

  async reload(): Promise<void> {
    const result = await this.api.list();

    this.keys.set(result.credentials);
  }

  edit(key: Passkey): void {
    this.removing.set(null);
    this.fields().reset({ label: this.displayName(key) });
    this.attempted.set(false);
    this.editing.set(key.id);
  }

  rename(event: Event, id: string): void {
    event.preventDefault();
    this.attempted.set(true);
    void submit(this.fields, {
      action: async () =>
        this.action.run(
          async () => {
            await this.api.rename(id, this.model().label);

            this.editing.set(null);

            await this.reload();
          },
          { name: `rename:${id}` },
        ),
      onInvalid: focusInvalid,
    });
  }

  remove(id: string): void {
    void this.action.run(
      async () => {
        await this.api.revoke(id);

        this.removing.set(null);

        await this.session.load(true);

        if (this.session.full()) {
          await this.reload();
        } else {
          await this.navigation.complete();
        }
      },
      { name: `remove:${id}` },
    );
  }

  protected cancelRemoval(trigger: HTMLButtonElement): void {
    this.removing.set(null);
    trigger.focus();
  }

  protected cancelRename(): void {
    this.editing.set(null);
  }

  protected toggleRemovalConfirmation(id: string): void {
    this.removing.update((current) => (current === id ? null : id));
  }

  private readonly initialize = afterNextRender(
    () => void this.action.load(() => this.reload()).finally(() => this.loading.set(false)),
  );
}
