import { Component, afterNextRender, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { NativeSignInApi, type NativeSignInRequest } from './sign-in-api';

import { Action } from '@visomi-stack/web-angular/app/auth/shared/action';
import { AuthFeedback } from '@visomi-stack/web-angular/app/auth/shared/feedback/feedback';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';
import { destination } from '@visomi-stack/web-angular/app/auth/session/navigation';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { Hosts } from '@visomi-stack/web-angular/app/hosts';
import { NavigationHeading } from '@visomi-stack/web-angular/app/shared/navigation-heading';
import { Button, BusyButton, Heading, Link, Text } from '@visomi-stack/web-angular/app/ui';

@Component({
  selector: 'app-native-sign-in',
  imports: [AuthFeedback, Button, BusyButton, Heading, Link, NavigationHeading, Text],
  providers: [Action, AuthHttp, NativeSignInApi],
  templateUrl: './sign-in.html',
})
export class NativeSignIn {
  private readonly api = inject(NativeSignInApi);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly hosts = inject(Hosts);
  private readonly session = inject(Session);
  private readonly navigation = inject(AuthNavigation);

  protected readonly action = inject(Action);

  protected readonly loading = signal(true);
  protected readonly confirmation = signal<{
    name: string;
    input: NativeSignInRequest;
  } | null>(null);

  protected readonly cancelLink = computed(() =>
    this.session.full() ? this.navigation.link('app', '/home') : this.navigation.authLink('/sign-in'),
  );

  protected readonly user = this.session.user;

  protected continue(): void {
    void this.action.run(
      async () => {
        const confirmation = this.confirmation();

        if (!confirmation) {
          return;
        }

        const { url } = await this.api.authorize(confirmation.input);

        this.hosts.navigateWithProgress(url);
      },
      { name: 'authorize' },
    );
  }

  private input() {
    const query = this.route.snapshot.queryParamMap;
    const field = (name: string) => (query.getAll(name).length === 1 ? query.get(name)! : '');

    return {
      app: field('app'),
      redirect: field('redirect'),
      challenge: field('challenge'),
      state: field('state'),
    };
  }

  private readonly initialize = afterNextRender(() => {
    void this.action.load(async () => {
      try {
        const input = this.input();
        const { name } = await this.api.validate(input);

        if (this.session.full()) {
          this.confirmation.set({ name, input });
        } else {
          const returnTo = this.navigation.validateReturnPath(this.router.url);

          if (!returnTo || !this.navigation.openAuth(destination(this.session.snapshot()), returnTo)) {
            throw new Error('navigation_cancelled');
          }
        }
      } catch {
        this.action.setError(
          $localize`:@@authNativeInvalid:This app sign-in request couldn’t be verified. Start again from the app.`,
        );
      } finally {
        this.loading.set(false);
      }
    });
  });
}
