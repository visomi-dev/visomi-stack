import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { Recovery } from '../recovery';

import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Heading, Text, Link } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { EmailEntry } from '@visomi-stack/web-angular/app/auth/shared/email-entry/email-entry';
import { Journey } from '@visomi-stack/web-angular/app/auth/shared/journey';

@Component({
  selector: 'app-recovery-request',
  imports: [NavigationHeading, Heading, Text, Link, RouterLink, AuthFeedback, EmailEntry],
  providers: [Action, AuthHttp, Recovery],
  templateUrl: './request.html',
})
export class RecoveryRequest {
  private readonly api = inject(Recovery);
  private readonly journey = inject(Journey);
  private readonly router = inject(Router);

  protected readonly navigation = inject(AuthNavigation);

  readonly action = inject(Action);

  request(email: string): void {
    void this.action.run(
      async () => {
        const pending = await this.api.request(email);

        this.journey.start('recovery', pending);

        await this.router.navigate([this.navigation.path('/recovery/verify')]);
      },
      { name: 'request' },
    );
  }
}
