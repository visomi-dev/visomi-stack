import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, afterNextRender, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { form, FormField, required, disabled, submit } from '@angular/forms/signals';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Skeleton,
  Button,
  BusyButton,
  LinkButton,
  Heading,
  Text,
  Link,
  Field,
  Input,
  Card,
} from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { Methods } from '@visomi-stack/web-angular/app/auth/session/methods';
import { requiredMessage, focusInvalid } from '@visomi-stack/web-angular/app/auth/shared/form-errors';
import { passwordPolicy } from '@visomi-stack/web-angular/app/auth/password/validation';
import { Passwords } from '@visomi-stack/web-angular/app/auth/password/passwords';

@Component({
  selector: 'app-manage-password',
  imports: [
    Skeleton,
    NavigationHeading,
    Button,
    BusyButton,
    LinkButton,
    Heading,
    Text,
    Link,
    Field,
    Input,
    FormField,
    RouterLink,
    AuthFeedback,
    Card,
  ],
  providers: [Action, AuthHttp, Passwords, Methods],
  templateUrl: './manage.html',
})
export class ManagePassword {
  private readonly api = inject(Passwords);
  private readonly methods = inject(Methods);
  private readonly session = inject(Session);
  private readonly destroyRef = inject(DestroyRef);

  private readonly owner = this.session.user()?.id;

  readonly model = signal({ password: '' });

  private readonly cleanup = this.destroyRef.onDestroy(() => this.model.set({ password: '' }));

  protected readonly navigation = inject(AuthNavigation);

  protected readonly loading = signal(true);

  readonly action = inject(Action);

  readonly exists = signal(false);
  readonly loaded = signal(false);
  readonly confirm = signal(false);
  readonly visible = signal(false);
  readonly attempted = signal(false);
  readonly phase = signal<'edit' | 'verify' | 'saving' | 'saved'>('edit');
  readonly restoreFocus = signal(false);

  readonly fields = form(this.model, (path) => {
    required(path.password, { message: requiredMessage });
    passwordPolicy(path.password);
    disabled(path, { when: () => this.action.busy() });
  });

  readonly showLabel = $localize`:@@authShowPassword:Show`;
  readonly hideLabel = $localize`:@@authHidePassword:Hide`;
  readonly passwordLabel = $localize`:@@authNewPassword:New password`;
  readonly policy = $localize`:@@authPasswordPolicy:Use 12–128 characters. You can use spaces and phrases.`;
  readonly confirmationTitle = $localize`:@@authPasswordConfirmTitle:Confirm your identity`;

  save(event: Event): void {
    event.preventDefault();

    if (this.phase() !== 'edit') {
      return;
    }

    this.attempted.set(true);
    void submit(this.fields, {
      action: async () => this.action.run(() => this.persist(), { name: 'save' }),
      onInvalid: focusInvalid,
    });
  }

  cancelVerification(): void {
    this.fields().reset({ password: '' });
    this.attempted.set(false);
    this.visible.set(false);
    this.phase.set('edit');
    this.restoreFocus.set(true);
  }

  editAgain(): void {
    if (this.phase() !== 'saved' || this.action.busy()) {
      return;
    }

    this.action.reset();
    this.confirm.set(false);
    this.restoreFocus.set(true);
    this.phase.set('edit');
  }

  remove(): void {
    void this.action.run(
      async () => {
        const result = await this.api.remove();

        this.confirm.set(false);

        await this.session.load(true);

        if (!this.session.full()) {
          await this.navigation.complete();

          return;
        }

        this.exists.set(false);
        this.action.setNotice(
          result?.notificationSent === false
            ? $localize`:@@authNotificationFailed:The change was saved, but the notification could not be sent.`
            : $localize`:@@authPasswordRemoved:Password removed.`,
        );
      },
      { name: 'remove' },
    );
  }

  protected togglePasswordVisibility(): void {
    this.visible.update((value) => !value);
  }

  protected cancelRemoval(trigger: HTMLButtonElement): void {
    this.confirm.set(false);
    trigger.focus();
  }

  protected toggleRemovalConfirmation(): void {
    this.confirm.update((value) => !value);
  }

  private async persist(): Promise<void> {
    if (!this.session.full() || this.session.user()?.id !== this.owner) {
      this.cancelVerification();

      throw new DOMException('Cancelled', 'AbortError');
    }

    this.phase.set('saving');

    try {
      const cancellation = this.session.cancellation();
      const result = await this.api.save(this.model().password, this.exists());

      if (cancellation.aborted || !this.session.full() || this.session.user()?.id !== this.owner) {
        this.cancelVerification();

        throw new DOMException('Cancelled', 'AbortError');
      }

      this.exists.set(true);
      this.fields().reset({ password: '' });
      this.attempted.set(false);
      this.visible.set(false);
      this.phase.set('saved');
      this.action.setNotice(
        result.notificationSent === false
          ? $localize`:@@authNotificationFailed:The change was saved, but the notification could not be sent.`
          : '',
      );
    } catch (error) {
      if (
        error instanceof HttpErrorResponse &&
        error.error?.error === 'reauthentication_required' &&
        this.session.full()
      ) {
        this.fields().reset({ password: '' });
        this.attempted.set(false);
        this.visible.set(false);
        this.phase.set('verify');
      } else {
        this.phase.set('edit');
        this.restoreFocus.set(false);

        throw error;
      }
    }
  }

  private readonly initialize = afterNextRender(
    () =>
      void this.action
        .load(async () => {
          const methods = await this.methods.list();

          this.exists.set(methods.password);
          this.loaded.set(true);
        })
        .finally(() => this.loading.set(false)),
  );

  private readonly protectDraft = effect((onCleanup) => {
    const cancellation = this.session.cancellation();

    if (!this.session.full() || this.session.user()?.id !== this.owner) {
      untracked(() => this.cancelVerification());
    }

    const clear = () => this.cancelVerification();

    cancellation.addEventListener('abort', clear, { once: true });
    onCleanup(() => cancellation.removeEventListener('abort', clear));
  });
}
