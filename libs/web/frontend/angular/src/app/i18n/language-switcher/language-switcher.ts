import { Component, LOCALE_ID, computed, inject } from '@angular/core';
import { Router } from '@angular/router';

import { Hosts } from '../../hosts';
import { AuthNavigation } from '../../auth/shared/navigation';

import { applicationMount, unmountAuthPath } from '@visomi-stack/web-shared-observability';
import { languageSwitcher } from '@visomi-stack/web-frontend-ui';

const authRestarts: Record<string, string> = Object.freeze({
  '/sign-in/verify': '/sign-in/password',
  '/reset-password': '/forgot-password',
  '/google/verify-email': '/sign-in',
  '/recovery/verify': '/recovery',
});

@Component({
  selector: 'app-language-switcher',
  templateUrl: './language-switcher.html',
  host: { class: 'inline-flex shrink-0' },
})
export class LanguageSwitcher {
  private readonly router = inject(Router);
  private readonly navigation = inject(AuthNavigation);
  private readonly hosts = inject(Hosts);

  private readonly url = computed(() => {
    const url = this.router.lastSuccessfulNavigation()?.finalUrl;

    return url ? this.router.serializeUrl(url) : this.router.url;
  });
  private readonly localizedPath = computed(() => this.stablePath());

  protected readonly styles = languageSwitcher;

  readonly locale = inject(LOCALE_ID);

  // Compile-time locales use separate bundles, so switching language requires document navigation.
  readonly english = computed(() => `${this.hosts.single ? applicationMount : ''}/en${this.localizedPath()}`);
  readonly spanish = computed(() => `${this.hosts.single ? applicationMount : ''}/es${this.localizedPath()}`);

  readonly languages = [
    { code: 'en', label: 'English' },
    { code: 'es', label: 'Español' },
  ] as const;

  private stablePath(): string {
    const current = this.url().split(/[?#]/, 1)[0];
    const path = this.hosts.single ? unmountAuthPath(current) : current;

    if (path === '/security/devices/review') {
      const request = this.router.parseUrl(this.url()).queryParams['requestId'];

      if (typeof request === 'string' && /^[a-f0-9-]{36}$/.test(request)) {
        return `${path}?requestId=${encodeURIComponent(request)}`;
      }

      return path;
    }

    if (
      (!this.hosts.single && this.hosts.isCurrent('auth')) ||
      path === '/sign-in' ||
      Object.hasOwn(authRestarts, path)
    ) {
      const restart = authRestarts[path] ?? path;
      const queryParams = this.navigation.returnQuery();

      return this.router.serializeUrl(this.router.createUrlTree([this.navigation.path(restart)], { queryParams }));
    }

    return this.url();
  }
}
