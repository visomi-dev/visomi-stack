import { Location } from '@angular/common';
import { Service, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { Hosts, type Surface } from '../../hosts';
import { BrowserTelemetry } from '../../observability/browser-telemetry';
import { Session } from '../session/session';
import type { Notified, Pending, SessionView } from '../session/models';
import { destination, safeReturnTo } from '../session/navigation';

import type { Journey } from './journey';

import { authPath, isNativeReturnPath, isVaultPath } from '@visomi-stack/web-shared-observability';

@Service()
export class AuthNavigation {
  private readonly router = inject(Router);
  private readonly hosts = inject(Hosts);
  private readonly location = inject(Location);
  private readonly session = inject(Session);
  private readonly telemetry = inject(BrowserTelemetry, { optional: true });

  private readonly failedNotification = signal(false);

  readonly notificationFailed = this.failedNotification.asReadonly();

  clearNotification(): void {
    this.failedNotification.set(false);
  }

  returnPath(): string | null {
    const value = this.router.parseUrl(this.router.url).queryParams['returnTo'];

    return this.validateReturnPath(typeof value === 'string' ? value : null);
  }

  validateReturnPath(value: string | null): string | null {
    return safeReturnTo(value, this.location.prepareExternalUrl('/'), this.hosts.single);
  }

  returnQuery(): { returnTo?: string } {
    const value = this.returnPath();

    return value ? { returnTo: value } : {};
  }

  path(path: string): string {
    return authPath(path, this.hosts.single);
  }

  link(host: Surface, path: string): string {
    return (
      (this.hosts.single ? '' : (this.hosts.origin(host) ?? '')) +
      this.location.prepareExternalUrl(host === 'vault' ? this.hosts.vaultPath(path) : this.path(path))
    );
  }

  follow(event: MouseEvent): void {
    if (
      !this.hosts.single ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.defaultPrevented ||
      !(event.currentTarget instanceof HTMLAnchorElement)
    ) {
      return;
    }

    const anchor = event.currentTarget;
    const base = this.location.prepareExternalUrl('/');

    if (!(anchor.origin === this.hosts.origin('app') && anchor.pathname.startsWith(base))) {
      return;
    }

    event.preventDefault();
    void this.router.navigateByUrl(`/${(anchor.pathname + anchor.search + anchor.hash).slice(base.length)}`);
  }

  authLink(path: string, returnTo?: string): string {
    const href = this.link('auth', path);

    return returnTo ? `${href}?${new URLSearchParams({ returnTo })}` : href;
  }

  openAuth(path: string, returnTo?: string): boolean {
    if (this.hosts.single) {
      const target = this.router.parseUrl(this.path(path));

      if (returnTo) {
        target.queryParams['returnTo'] = returnTo;
      }

      void this.router.navigateByUrl(target);

      return true;
    }

    const url = this.authLink(path, returnTo);

    return this.hosts.navigate(url);
  }

  returnLink(): string {
    return this.destinationLink(this.returnPath() ?? '/security');
  }

  async complete(result?: Notified, returnTo = this.returnPath()): Promise<boolean> {
    this.failedNotification.set(result?.notificationSent === false);

    if (this.session.status() !== 'ready') {
      return this.router.navigateByUrl(this.path('/sign-in'));
    }

    const target = returnTo ?? '/home';
    const native = isNativeReturnPath(target);

    if (!this.session.full()) {
      const restricted = this.path(destination(this.session.snapshot()));

      return native
        ? this.router.navigate([restricted], { queryParams: { returnTo } })
        : this.router.navigateByUrl(restricted);
    }

    const authHost = this.hosts.isCurrent('auth');

    if (!this.hosts.single && authHost && this.telemetry) {
      const version = this.session.operationVersion();

      // Leaving auth can interrupt a completed flow's report even with keepalive.
      await this.telemetry.settleFlowReports();

      if (version !== this.session.operationVersion() || !this.session.full()) {
        return false;
      }
    }

    if (!native && !this.hosts.single && this.hosts.navigateWithProgress(this.destinationLink(target, authHost))) {
      return true;
    }

    return this.router.navigateByUrl(this.path(target));
  }

  async completeGoogle(result: SessionView | (Pending & { factor: 'email' }), journey: Journey): Promise<void> {
    let navigation: Promise<boolean>;

    if ('access' in result) {
      navigation = this.complete();
    } else {
      journey.start('google', result);
      navigation = this.router.navigate([this.path('/google/verify-email')], { queryParams: this.returnQuery() });
    }

    const navigated = await navigation;

    if (!navigated) {
      throw new Error('navigation_cancelled');
    }
  }

  private destinationLink(path: string, handoff = false): string {
    if (isNativeReturnPath(path)) {
      return this.link('auth', path);
    }

    const { pathname, searchParams } = new URL(path, 'https://internal.invalid');
    const surface =
      isVaultPath(pathname) ||
      pathname === '/' ||
      pathname === '/notifications' ||
      /^\/(?:db-example(?!\/cloud(?:\/|$))|unlock)(?:\/|$)/.test(pathname) ||
      (pathname === '/security' && searchParams.has('tenantId'))
        ? 'vault'
        : 'app';

    if (handoff && this.hosts.origins) {
      const target = this.location.prepareExternalUrl(path);

      return `${this.hosts.origin(surface)}/session/start?${new URLSearchParams({ target })}`;
    }

    return this.link(surface, path);
  }
}
