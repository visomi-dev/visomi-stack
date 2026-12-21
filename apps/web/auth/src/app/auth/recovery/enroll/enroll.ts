import { Component, DestroyRef, inject, signal } from '@angular/core';
import { form, FormField, required, disabled, submit } from '@angular/forms/signals';

import { Recovery } from '../recovery';

import { BrowserTelemetry, measureFlow } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Text, Field, Input, Disclosure } from '@visomi-stack/web-angular/app/ui';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { Logout } from '@visomi-stack/web-angular/app/auth/session/logout';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { CodeEntry } from '@visomi-stack/web-angular/app/auth/shared/code-entry/code-entry';
import { Passkeys } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';
import { passwordPolicy } from '@visomi-stack/web-angular/app/auth/password/validation';
import { requiredMessage, focusInvalid } from '@visomi-stack/web-angular/app/auth/shared/form-errors';
import type { FactorPending } from '@visomi-stack/web-angular/app/auth/session/models';

@Component({
  selector: 'app-recovery-enroll',
  imports: [
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Field,
    Input,
    FormField,
    AuthFeedback,
    CodeEntry,
    Disclosure,
  ],
  providers: [Action, AuthHttp, Passkeys, Recovery, Logout],
  templateUrl: './enroll.html',
})
export class Enroll {
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });
  private readonly api = inject(Recovery);
  private readonly keys = inject(Passkeys);
  private readonly navigation = inject(AuthNavigation);
  private readonly session = inject(Session);
  private readonly signOut = inject(Logout);
  private readonly destroyRef = inject(DestroyRef);

  private replacement = '';

  readonly model = signal({ password: '' });
  private readonly cleanup = this.destroyRef.onDestroy(() => {
    this.replacement = '';
    this.model.set({ password: '' });
  });

  readonly action = inject(Action);

  readonly pending = signal<FactorPending | null>(null);
  readonly backup = signal(false);
  readonly registered = signal(this.session.snapshot().method === 'passkey');
  readonly visible = signal(false);
  readonly attempted = signal(false);

  readonly fields = form(this.model, (path) => {
    required(path.password, { message: requiredMessage });
    passwordPolicy(path.password);
    disabled(path, { when: () => this.action.busy() });
  });

  readonly showLabel = $localize`:@@authShowPassword:Show`;
  readonly hideLabel = $localize`:@@authHidePassword:Hide`;
  readonly passwordLabel = $localize`:@@authNewPassword:New password`;
  readonly policy = $localize`:@@authPasswordPolicy:Use 12–128 characters. You can use spaces and phrases.`;

  passkey(): void {
    void this.action.run(
      async () => {
        await measureFlow(
          this.telemetry,
          'recovery',
          () => this.keys.register(),
          () => true,
        );

        this.registered.set(true);
      },
      { name: 'passkey' },
    );
  }

  provePasskey(): void {
    void this.action.run(
      async () => {
        await measureFlow(
          this.telemetry,
          'recovery',
          () => this.keys.authenticate(),
          (result) => result.access !== 'full',
        );

        await this.navigation.complete();
      },
      { name: 'provePasskey' },
    );
  }

  password(event: Event): void {
    event.preventDefault();
    this.attempted.set(true);
    void submit(this.fields, {
      action: async () =>
        this.action.run(
          async () => {
            try {
              this.replacement = this.model().password;

              const pending = await this.api.password(this.replacement);

              this.pending.set(pending);
            } catch (error) {
              this.replacement = '';

              throw error;
            } finally {
              this.fields().reset({ password: '' });
              this.attempted.set(false);
            }
          },
          { name: 'password' },
        ),
      onInvalid: focusInvalid,
    });
  }

  completePassword(code: string): void {
    const pending = this.pending();

    if (!pending) {
      return;
    }

    void this.action.run(
      async () => {
        const result = await this.api.completePassword(pending.flowId, this.replacement, {
          kind: this.backup() ? 'recovery_code' : pending.factor,
          code,
        });

        this.replacement = '';
        this.pending.set(null);

        await this.navigation.complete(result);
      },
      { name: 'completePassword' },
    );
  }

  restart(): void {
    this.pending.set(null);
    this.replacement = '';
    this.fields().reset({ password: '' });
    this.attempted.set(false);
    this.backup.set(false);
    this.visible.set(false);
    this.action.setError('');
    this.action.setNotice('');
  }

  logout(): void {
    void this.signOut.run();
  }

  protected togglePasswordVisibility(): void {
    this.visible.update((value) => !value);
  }

  protected switchVerificationMethod(): void {
    this.backup.update((value) => !value);
  }
}
