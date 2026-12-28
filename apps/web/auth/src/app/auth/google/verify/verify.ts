import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { BrowserTelemetry, measureFlow } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Heading, Text, LinkButton, Alert } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { CodeEntry } from '@visomi-stack/web-angular/app/auth/shared/code-entry/code-entry';
import { ResendCode } from '@visomi-stack/web-angular/app/auth/shared/resend/resend';
import { Google } from '@visomi-stack/web-angular/app/auth/google/google';

@Component({
  selector: 'app-google-verify',
  imports: [NavigationHeading, Heading, Text, LinkButton, Alert, RouterLink, AuthFeedback, CodeEntry, ResendCode],
  providers: [Action, AuthHttp, Google],
  templateUrl: './verify.html',
})
export class GoogleVerify {
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });
  private readonly google = inject(Google);

  private returnTo: string | null = null;

  protected readonly navigation = inject(AuthNavigation);

  protected readonly loading = signal(this.google.single);

  readonly journey = inject(Journey);
  readonly action = inject(Action);

  verify(code: string): void {
    const pending = this.journey.challenge();

    if (pending?.purpose !== 'google') {
      return;
    }

    void this.action.run(
      async () => {
        await measureFlow(this.telemetry, 'signin_google', () => this.google.verify(pending.flowId, code));

        this.journey.clear();

        await this.navigation.complete(undefined, this.returnTo ?? this.navigation.returnPath());
      },
      { name: 'verify' },
    );
  }

  private readonly restore = afterNextRender(() => {
    if (!this.google.single || this.journey.challenge()) {
      this.loading.set(false);

      return;
    }

    void this.action
      .load(async () => {
        const pending = await this.google.pending();

        if (!pending) {
          return;
        }

        this.returnTo = this.navigation.validateReturnPath(pending.returnTo);
        this.journey.start('google', pending);
      })
      .finally(() => this.loading.set(false));
  });
}
