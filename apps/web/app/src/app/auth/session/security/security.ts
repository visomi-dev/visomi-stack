import { Component, afterNextRender, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Skeleton, Heading, Text, Link, Card } from '@visomi-stack/web-angular/app/ui';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { Methods, type MethodsView } from '@visomi-stack/web-angular/app/auth/session/methods';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';

@Component({
  selector: 'app-security',
  imports: [Skeleton, NavigationHeading, Heading, Text, Link, Card, RouterLink, AuthFeedback],
  providers: [Action, AuthHttp, Methods],
  templateUrl: './security.html',
})
export class Security {
  private readonly api = inject(Methods);

  protected readonly navigation = inject(AuthNavigation);

  protected readonly loading = signal(true);

  readonly session = inject(Session);
  readonly action = inject(Action);

  readonly methods = signal<MethodsView | null>(null);

  readonly enabled = $localize`:@@authEnabled:Enabled`;
  readonly disabled = $localize`:@@authNotEnabled:Not enabled`;

  private readonly loadMethods = afterNextRender(() => {
    void this.action
      .load(async () => {
        const methods = await this.api.list();

        this.methods.set(methods);

        await this.session.loadProviders();
      })
      .finally(() => this.loading.set(false));
  });
}
