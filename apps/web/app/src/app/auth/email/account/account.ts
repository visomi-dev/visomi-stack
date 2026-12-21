import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Text, Link } from '@visomi-stack/web-angular/app/ui';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { EmailEntry } from '@visomi-stack/web-angular/app/auth/shared/email-entry/email-entry';
import { CodeEntry } from '@visomi-stack/web-angular/app/auth/shared/code-entry/code-entry';
import type { Pending } from '@visomi-stack/web-angular/app/auth/session/models';
import { Email } from '@visomi-stack/web-angular/app/auth/email/email';

@Component({
  selector: 'app-account',
  imports: [
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Link,
    RouterLink,
    AuthFeedback,
    EmailEntry,
    CodeEntry,
  ],
  providers: [Action, AuthHttp, Email],
  templateUrl: './account.html',
})
export class Account {
  private readonly email = inject(Email);

  readonly session = inject(Session);
  readonly action = inject(Action);

  readonly pending = signal<Pending | null>(null);

  readonly changeLabel = $localize`:@@authChangeEmail:Change email`;

  change(email: string): void {
    void this.action.run(
      async () => {
        const pending = await this.email.change(email);

        this.pending.set(pending);
      },
      { name: 'change' },
    );
  }

  resend(): void {
    const pending = this.pending();

    if (pending) {
      void this.action.run(
        async () => {
          const next = await this.email.resend(pending.flowId);

          this.pending.set(next);
          this.action.setNotice($localize`:@@authCodeSent:Check your email for a new code.`);
        },
        { name: 'resend' },
      );
    }
  }

  verify(code: string): void {
    const pending = this.pending();

    if (!pending) {
      return;
    }

    void this.action.run(
      async () => {
        const result = await this.email.completeChange(pending.flowId, code);

        this.pending.set(null);
        this.action.setNotice(
          result.notificationSent === false
            ? $localize`:@@authNotificationFailed:The change was saved, but the notification could not be sent.`
            : $localize`:@@authEmailChanged:Email updated.`,
        );
      },
      { name: 'verify' },
    );
  }

  protected cancelEmailChange(): void {
    this.pending.set(null);
  }
}
