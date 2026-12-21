import { Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import { BrowserTelemetry, measureFlow } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, Heading, Text, Link } from '@visomi-stack/web-angular/app/ui';
import { EmailEntry } from '@visomi-stack/web-angular/app/auth/shared/email-entry/email-entry';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { GoogleButton } from '@visomi-stack/web-angular/app/auth/google/google-button/google-button';
import { GoogleProgress } from '@visomi-stack/web-angular/app/auth/google/google-progress/google-progress';
import type { Pending, SessionView } from '@visomi-stack/web-angular/app/auth/session/models';
import { Passkeys } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';

@Component({
  selector: 'app-sign-up',
  imports: [
    NavigationHeading,
    Button,
    Heading,
    Text,
    Link,
    RouterLink,
    EmailEntry,
    AuthFeedback,
    GoogleButton,
    GoogleProgress,
  ],
  providers: [Action, AuthHttp, Passkeys],
  templateUrl: './sign-up.html',
})
export class SignUp {
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });
  private readonly keys = inject(Passkeys);
  private readonly journey = inject(Journey);

  readonly session = inject(Session);
  readonly navigation = inject(AuthNavigation);
  readonly action = inject(Action);

  readonly createLabel = $localize`:@@authCreatePasskeyAccount:Create account with a passkey`;

  register(email: string): void {
    void this.action.run(
      async () => {
        const result = await measureFlow(this.telemetry, 'signup', () => this.keys.register(email));

        if (result.flowId && result.expiresAt) {
          this.journey.start('email', { flowId: result.flowId, expiresAt: result.expiresAt });
        }

        await this.navigation.complete();
      },
      { name: 'register' },
    );
  }

  google(result: SessionView | (Pending & { factor: 'email' })): void {
    void this.action.run(() => this.navigation.completeGoogle(result, this.journey), { name: 'provider' });
  }
}
