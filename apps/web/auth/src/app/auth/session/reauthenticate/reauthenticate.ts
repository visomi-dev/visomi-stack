import { Component, afterNextRender, computed, inject, input, output, signal } from '@angular/core';
import { form, FormField, required, disabled, submit } from '@angular/forms/signals';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Skeleton,
  Button,
  BusyButton,
  Heading,
  Text,
  Link,
  Field,
  Input,
  Disclosure,
} from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { CodeEntry } from '@visomi-stack/web-angular/app/auth/shared/code-entry/code-entry';
import { ResendCode } from '@visomi-stack/web-angular/app/auth/shared/resend/resend';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { requiredMessage, focusInvalid } from '@visomi-stack/web-angular/app/auth/shared/form-errors';
import { Passkeys } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';
import { Passwords } from '@visomi-stack/web-angular/app/auth/password/passwords';
import { GoogleButton } from '@visomi-stack/web-angular/app/auth/google/google-button/google-button';
import { GoogleProgress } from '@visomi-stack/web-angular/app/auth/google/google-progress/google-progress';
import { Google } from '@visomi-stack/web-angular/app/auth/google/google';
import { Methods, type MethodsView } from '@visomi-stack/web-angular/app/auth/session/methods';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import type { FactorPending, Pending, SessionView } from '@visomi-stack/web-angular/app/auth/session/models';

type Reauthentication = (FactorPending & { method: 'password' }) | (Pending & { method: 'google'; factor: 'email' });

@Component({
  selector: 'app-reauthenticate',
  imports: [
    Skeleton,
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Link,
    Field,
    Input,
    Disclosure,
    FormField,
    AuthFeedback,
    CodeEntry,
    ResendCode,
    GoogleButton,
    GoogleProgress,
  ],
  providers: [Action, AuthHttp, Methods, Passkeys, Passwords, Google],
  templateUrl: './reauthenticate.html',
})
export class Reauthenticate {
  private readonly methodApi = inject(Methods);
  private readonly passkeys = inject(Passkeys);
  private readonly passwords = inject(Passwords);
  private readonly googleApi = inject(Google);
  private readonly journey = inject(Journey);

  protected readonly loading = signal(true);

  readonly session = inject(Session);

  readonly methods = signal<MethodsView | null>(null);

  protected readonly otherMethods = computed(
    () =>
      Boolean(this.methods()?.passkeys.length) ||
      (Boolean(this.methods()?.google.length) && Boolean(this.session.providers()?.google?.enabled)),
  );

  readonly navigation = inject(AuthNavigation);
  readonly action = inject(Action);

  readonly embedded = input(false);
  readonly heading = input($localize`:@@authReauthTitle:Confirm it’s you`);
  readonly description = input(
    $localize`:@@authReauthDescription:Use one of your sign-in methods to confirm it’s you. You can review the security change again afterward.`,
  );
  readonly completed = output<void>();
  readonly cancelled = output<void>();

  readonly pending = signal<Reauthentication | null>(null);
  readonly backup = signal(false);
  readonly visible = signal(false);
  readonly model = signal({ password: '' });
  readonly attempted = signal(false);

  readonly fields = form(this.model, (path) => {
    required(path.password, { message: requiredMessage });
    disabled(path, { when: () => this.action.busy() });
  });

  readonly showLabel = $localize`:@@authShowPassword:Show`;
  readonly hideLabel = $localize`:@@authHidePassword:Hide`;
  readonly passwordLabel = $localize`:@@authCurrentPassword:Current password`;

  cancel(): void {
    this.journey.clear();
    this.cancelled.emit();
  }

  passkey(): void {
    void this.action.run(
      async () => {
        await this.passkeys.authenticate();

        await this.complete();
      },
      { name: 'passkey' },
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
              const pending = await this.passwords.startReauth(this.model().password);

              this.pending.set({ ...pending, method: 'password' });
              this.backup.set(false);
              this.journey.start('password', pending);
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

  verify(code: string): void {
    const pending = this.pending();

    if (!pending) {
      return;
    }

    void this.action.run(
      async () => {
        if (pending.method === 'google') {
          await this.googleApi.verify(pending.flowId, code);
        } else {
          await this.passwords.completeReauth(pending.flowId, {
            kind: pending.factor === 'totp' && this.backup() ? 'recovery_code' : pending.factor,
            code,
          });
        }

        this.journey.clear();

        await this.complete();
      },
      { name: 'verify' },
    );
  }

  google(result: SessionView | (Pending & { factor: 'email' })): void {
    if ('access' in result) {
      void this.action.run(() => this.complete(), { name: 'provider' });
    } else {
      this.pending.set({ ...result, method: 'google' });
      this.backup.set(false);
      this.journey.start('google', result);
    }
  }

  protected togglePasswordVisibility(): void {
    this.visible.update((value) => !value);
  }

  protected switchVerificationMethod(): void {
    this.backup.update((value) => !value);
  }

  private async complete(): Promise<void> {
    this.journey.clear();

    if (this.embedded()) {
      this.completed.emit();

      return;
    }

    const navigated = await this.navigation.complete();

    if (!navigated) {
      throw new Error('navigation_cancelled');
    }
  }

  private readonly initialize = afterNextRender(
    () =>
      void this.action
        .load(async () => {
          const methods = await this.methodApi.list();

          await this.session.loadProviders();

          this.methods.set(methods);
        })
        .finally(() => this.loading.set(false)),
  );
}
