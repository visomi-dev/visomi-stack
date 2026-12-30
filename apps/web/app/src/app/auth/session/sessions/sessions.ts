import { DatePipe } from '@angular/common';
import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Skeleton, Button, BusyButton, Heading, Text, Link, Card } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Methods, type SessionEntry } from '@visomi-stack/web-angular/app/auth/session/methods';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';

@Component({
  selector: 'app-sessions',
  imports: [
    Skeleton,
    NavigationHeading,
    Button,
    BusyButton,
    Heading,
    Text,
    Link,
    Card,
    RouterLink,
    AuthFeedback,
    DatePipe,
  ],
  providers: [Action, AuthHttp, Methods],
  templateUrl: './sessions.html',
})
export class Sessions {
  private readonly api = inject(Methods);
  private readonly session = inject(Session);
  private readonly navigation = inject(AuthNavigation);

  protected readonly loading = signal(true);

  protected readonly platforms: Record<SessionEntry['platform'], string> = {
    web: $localize`:@@authPlatformWeb:Web`,
    android: 'Android',
    ios: 'iOS',
    macos: 'macOS',
    windows: 'Windows',
    linux: 'Linux',
  };

  readonly action = inject(Action);

  readonly entries = signal<SessionEntry[]>([]);
  readonly confirm = signal<string | null>(null);

  readonly currentLabel = $localize`:@@authCurrentSession:Current session`;
  readonly otherLabel = $localize`:@@authOtherSession:Other session`;
  readonly unknownLabel = $localize`:@@authUnknownMethod:Not available`;

  methodLabel(value: string | undefined): string {
    switch (value) {
      case 'passkey':
        return $localize`:@@authMethodPasskey:Passkey`;
      case 'password':
        return $localize`:@@authPassword:Password`;
      case 'google':
        return 'Google';
      case 'recovery':
        return $localize`:@@authMethodRecovery:Recovery`;
      case 'device':
        return $localize`:@@authMethodDevice:Device approval`;
      default:
        return this.unknownLabel;
    }
  }

  async reload(): Promise<void> {
    const result = await this.api.sessions();

    this.entries.set(result.sessions);
  }

  revoke(id: string): void {
    void this.action.run(
      async () => {
        await this.api.revoke(id);

        this.confirm.set(null);

        await this.session.load(true);

        if (this.session.full()) {
          await this.reload();
        } else {
          await this.navigation.complete();
        }
      },
      { name: `revoke:${id}` },
    );
  }

  revokeOthers(): void {
    void this.action.run(
      async () => {
        await this.api.revokeOthers();

        this.confirm.set(null);

        await this.reload();
      },
      { name: 'revokeOthers' },
    );
  }

  protected cancelRevocation(trigger: HTMLButtonElement): void {
    this.confirm.set(null);
    trigger.focus();
  }

  protected toggleRevocationConfirmation(id: string): void {
    this.confirm.update((current) => (current === id ? null : id));
  }

  private readonly initialize = afterNextRender(
    () => void this.action.load(() => this.reload()).finally(() => this.loading.set(false)),
  );
}
