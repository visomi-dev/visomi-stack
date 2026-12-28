import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Heading, Text, Link } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';
import { EmailEntry } from '@visomi-stack/web-angular/app/auth/shared/email-entry/email-entry';
import { Passwords } from '@visomi-stack/web-angular/app/auth/password/passwords';

@Component({
  selector: 'app-reset-request',
  imports: [NavigationHeading, Heading, Text, Link, RouterLink, AuthFeedback, EmailEntry],
  providers: [Action, AuthHttp, Passwords],
  templateUrl: './reset-request.html',
})
export class ResetRequest {
  private readonly passwords = inject(Passwords);
  private readonly journey = inject(Journey);
  private readonly router = inject(Router);

  protected readonly navigation = inject(AuthNavigation);

  readonly action = inject(Action);

  request(email: string): void {
    void this.action.run(
      async () => {
        const pending = await this.passwords.reset(email);

        this.journey.start('reset', pending);

        await this.router.navigate([this.navigation.path('/reset-password')]);
      },
      { name: 'request' },
    );
  }
}
