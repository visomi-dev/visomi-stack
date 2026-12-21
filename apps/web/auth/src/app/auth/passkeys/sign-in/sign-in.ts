import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Text, Link, Alert } from '@visomi-stack/web-angular/app/ui';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { GoogleButton } from '@visomi-stack/web-angular/app/auth/google/google-button/google-button';
import { GoogleProgress } from '@visomi-stack/web-angular/app/auth/google/google-progress/google-progress';
import type { Pending, SessionView } from '@visomi-stack/web-angular/app/auth/session/models';
import { Passkeys } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';

@Component({
  selector: 'app-sign-in',
  imports: [
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Link,
    Alert,
    RouterLink,
    AuthFeedback,
    GoogleButton,
    GoogleProgress,
  ],
  providers: [Action, AuthHttp, Passkeys],
  templateUrl: './sign-in.html',
})
export class SignIn {
  private readonly keys = inject(Passkeys);
  private readonly journey = inject(Journey);

  readonly session = inject(Session);
  readonly navigation = inject(AuthNavigation);
  readonly action = inject(Action);

  retry(): void {
    void this.action.run(
      async () => {
        await this.session.load(true);

        await this.session.loadProviders();

        if (this.session.status() === 'ready' && this.session.snapshot().access !== 'anonymous') {
          await this.navigation.complete();
        }
      },
      { name: 'retry' },
    );
  }

  passkey(): void {
    void this.action.run(
      async () => {
        await this.keys.authenticate(false, true);

        await this.navigation.complete();
      },
      { name: 'passkey' },
    );
  }

  google(result: SessionView | (Pending & { factor: 'email' })): void {
    void this.action.run(() => this.navigation.completeGoogle(result, this.journey), { name: 'provider' });
  }
}
