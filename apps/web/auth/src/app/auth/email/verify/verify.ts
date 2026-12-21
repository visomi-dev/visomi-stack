import { Component, DestroyRef, afterNextRender, computed, inject, signal } from '@angular/core';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Text } from '@visomi-stack/web-angular/app/ui';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { Logout } from '@visomi-stack/web-angular/app/auth/session/logout';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { CodeEntry } from '@visomi-stack/web-angular/app/auth/shared/code-entry/code-entry';
import { EmailEntry } from '@visomi-stack/web-angular/app/auth/shared/email-entry/email-entry';
import { ResendCode } from '@visomi-stack/web-angular/app/auth/shared/resend/resend';
import { Email } from '@visomi-stack/web-angular/app/auth/email/email';

@Component({
  selector: 'app-email-verify',
  imports: [NavigationHeading, Button, BusyButton, Heading, Text, AuthFeedback, CodeEntry, EmailEntry, ResendCode],
  providers: [Action, AuthHttp, Email, Logout],
  templateUrl: './verify.html',
})
export class EmailVerify {
  private readonly email = inject(Email);
  private readonly navigation = inject(AuthNavigation);
  private readonly signOut = inject(Logout);
  private readonly destroyRef = inject(DestroyRef);

  private readonly clock = signal(0);

  readonly session = inject(Session);
  readonly journey = inject(Journey);
  readonly action = inject(Action);

  readonly pending = computed(() => {
    const challenge = this.journey.challenge();

    return challenge?.purpose === 'email' && Date.parse(challenge.expiresAt) > this.clock() ? challenge : null;
  });

  request(address?: string): void {
    void this.action.run(
      async () => {
        const pending = await this.email.request(address);

        this.journey.start('email', pending);

        await this.session.load(true);
      },
      { name: 'request' },
    );
  }

  verify(code: string): void {
    const pending = this.pending();

    if (!pending) {
      return;
    }

    void this.action.run(
      async () => {
        await this.email.verify(pending.flowId, code);

        this.journey.clear();

        await this.navigation.complete();
      },
      { name: 'verify' },
    );
  }

  logout(): void {
    void this.signOut.run({ clearFlowState: () => this.journey.clear() });
  }

  private readonly initialize = afterNextRender(() => {
    this.clock.set(Date.now());
    const timer = setInterval(() => this.clock.set(Date.now()), 1000);

    this.destroyRef.onDestroy(() => clearInterval(timer));
  });
}
