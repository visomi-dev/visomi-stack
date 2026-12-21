import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Text, Link, Card } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { BackupDisplay } from '@visomi-stack/web-angular/app/auth/totp/backup-display/backup-display';
import { Totp } from '@visomi-stack/web-angular/app/auth/totp/totp';

@Component({
  selector: 'app-backup-codes',
  imports: [NavigationHeading, Button, BusyButton, Heading, Text, Link, RouterLink, AuthFeedback, BackupDisplay, Card],
  providers: [Action, AuthHttp, Totp],
  templateUrl: './backup-codes.html',
})
export class BackupCodes {
  private readonly api = inject(Totp);
  private readonly destroyRef = inject(DestroyRef);

  readonly codes = signal<string[]>([]);

  private readonly cleanup = this.destroyRef.onDestroy(() => this.codes.set([]));

  readonly action = inject(Action);

  readonly confirm = signal(false);

  regenerate(): void {
    void this.action.run(
      async () => {
        const result = await this.api.regenerate();

        this.codes.set(result.recoveryCodes);
        this.confirm.set(false);
      },
      { name: 'regenerate' },
    );
  }

  protected cancelReplacement(trigger: HTMLButtonElement): void {
    this.confirm.set(false);
    trigger.focus();
  }

  protected toggleReplacementConfirmation(): void {
    this.confirm.update((value) => !value);
  }
}
