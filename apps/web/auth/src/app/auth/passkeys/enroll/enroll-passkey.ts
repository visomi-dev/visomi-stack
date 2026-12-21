import { Component, inject } from '@angular/core';

import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Passkeys } from '@visomi-stack/web-angular/app/auth/passkeys/passkeys';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { BusyButton, Button, Heading, Link } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-enroll-passkey',
  imports: [AuthFeedback, BusyButton, Button, Heading, Link, NavigationHeading],
  providers: [Action, AuthHttp, Passkeys],
  templateUrl: './enroll-passkey.html',
})
export class EnrollPasskey {
  private readonly passkeys = inject(Passkeys);

  protected readonly action = inject(Action);
  protected readonly navigation = inject(AuthNavigation);

  protected add(): void {
    void this.action.run(
      async () => {
        await this.passkeys.register();

        await this.navigation.complete();
      },
      { name: 'add' },
    );
  }
}
