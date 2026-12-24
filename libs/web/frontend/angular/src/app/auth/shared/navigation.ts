import { Location } from '@angular/common';
import { Service, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { Hosts, type WebOrigins } from '../../hosts';
import { BrowserTelemetry } from '../../observability/browser-telemetry';
import { Session } from '../session/session';
import type { Notified, Pending, SessionView } from '../session/models';
import { destination, safeReturnTo } from '../session/navigation';

import type { Journey } from './journey';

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

    return safeReturnTo(typeof value === 'string' ? value : null, this.location.prepareExternalUrl('/'));
  }

  returnQuery(): { returnTo?: string } {
    const value = this.returnPath();

    return value ? { returnTo: value } : {};
  }

  link(host: keyof WebOrigins, path: string): string {
    return (this.hosts.origins?.[host] ?? '') + this.location.prepareExternalUrl(path);
  }

  authLink(path: string, returnTo?: string): string {
    const href = this.link('auth', path);

    return returnTo ? `${href}?${new URLSearchParams({ returnTo })}` : href;
  }

  openAuth(path: string, returnTo?: string): boolean {
    const url = this.authLink(path, returnTo);

    return this.hosts.navigate(url);
  }

  returnLink(): string {
    return this.destinationLink(this.returnPath() ?? '/security');
  }

  async complete(result?: Notified): Promise<boolean> {
    this.failedNotification.set(result?.notificationSent === false);

    if (this.session.status() !== 'ready') {
      return this.router.navigateByUrl('/sign-in');
    }

    if (this.session.full() && this.hosts.isCurrent('auth') && this.telemetry) {
      const version = this.session.operationVersion();

      // Leaving auth can interrupt a completed flow's report even with keepalive.
      await this.telemetry.settleFlowReports();

      if (version !== this.session.operationVersion() || !this.session.full()) {
        return false;
      }
    }

    const target = this.session.full() ? (this.returnPath() ?? '/home') : destination(this.session.snapshot());

    if (
      this.session.full() &&
      this.hosts.navigateWithProgress(this.destinationLink(target, this.hosts.isCurrent('auth')))
    ) {
      return true;
    }

    return this.router.navigateByUrl(target);
  }

  async completeGoogle(result: SessionView | (Pending & { factor: 'email' }), journey: Journey): Promise<void> {
    let navigation: Promise<boolean>;

    if ('access' in result) {
      navigation = this.complete();
    } else {
      journey.start('google', result);
      navigation = this.router.navigate(['/google/verify-email'], { queryParams: this.returnQuery() });
    }

    const navigated = await navigation;

    if (!navigated) {
      throw new Error('navigation_cancelled');
    }
  }

  private destinationLink(path: string, handoff = false): string {
    const { pathname, searchParams } = new URL(path, 'https://internal.invalid');
    const surface =
      pathname === '/' ||
      /^\/(?:db-example(?!\/cloud(?:\/|$))|unlock)(?:\/|$)/.test(pathname) ||
      (pathname === '/security' && searchParams.has('tenantId'))
        ? 'vault'
        : 'app';

    if (handoff && this.hosts.origins) {
      const target = this.location.prepareExternalUrl(path);

      return `${this.hosts.origins[surface]}/session/start?${new URLSearchParams({ target })}`;
    }

    return this.link(surface, path);
  }
}
