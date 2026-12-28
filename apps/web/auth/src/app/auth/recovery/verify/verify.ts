import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { form, FormField, required, pattern, disabled, submit } from '@angular/forms/signals';

import { Recovery } from '../recovery';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import {
  Button,
  BusyButton,
  Heading,
  Text,
  LinkButton,
  Alert,
  Field,
  Input,
  PinInput,
  Select,
} from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { ResendCode } from '@visomi-stack/web-angular/app/auth/shared/resend/resend';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import {
  codeLength,
  codeMessage,
  requiredMessage,
  focusInvalid,
} from '@visomi-stack/web-angular/app/auth/shared/form-errors';
import type { Factor } from '@visomi-stack/web-angular/app/auth/session/models';

@Component({
  selector: 'app-recovery-verify',
  imports: [
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    LinkButton,
    Alert,
    Field,
    Input,
    PinInput,
    Select,
    FormField,
    RouterLink,
    AuthFeedback,
    ResendCode,
  ],
  providers: [Action, AuthHttp, Recovery],
  templateUrl: './verify.html',
})
export class RecoveryVerify {
  private readonly api = inject(Recovery);

  protected readonly navigation = inject(AuthNavigation);

  readonly journey = inject(Journey);
  readonly action = inject(Action);

  readonly model = signal({ code: '', kind: 'none', factor: '' });
  readonly attempted = signal(false);

  readonly fields = form(this.model, (path) => {
    required(path.code, { message: requiredMessage });
    pattern(path.code, /^\d{6}$/, { message: codeMessage });
    required(path.factor, { when: () => this.model().kind !== 'none', message: requiredMessage });
    pattern(path.factor, /^\d{6}$/, { when: () => this.model().kind === 'totp', message: codeMessage });
    disabled(path, { when: () => this.action.busy() });
  });

  readonly codeLength = codeLength;
  readonly emailLabel = $localize`:@@authEmailCode:Email verification code`;
  readonly factorLabel = $localize`:@@authAdditionalCode:Additional verification`;

  verify(event: Event): void {
    event.preventDefault();
    this.attempted.set(true);
    void submit(this.fields, {
      action: async () =>
        this.action.run(
          async () => {
            const pending = this.journey.challenge();

            if (pending?.purpose !== 'recovery') {
              return;
            }

            const value = this.model();

            try {
              const result = await this.api.verify(
                pending.flowId,
                value.code,
                value.kind === 'none' ? undefined : { kind: value.kind as Factor['kind'], code: value.factor },
              );

              this.journey.clear();

              await this.navigation.complete(result);
            } finally {
              this.fields().reset({ ...this.model(), code: '', factor: '' });
              this.attempted.set(false);
            }
          },
          { name: 'verify' },
        ),
      onInvalid: focusInvalid,
    });
  }

  protected changeFactor(): void {
    this.fields.factor().reset('');
  }
}
