import { DOCUMENT } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { DestroyRef, InjectionToken, Service, inject } from '@angular/core';

import { sessionLoss } from './session-loss';

import {
  applicationMount,
  unmountAuthPath,
  appVisitPage,
  isVaultPath,
  type BrowserErrorCode,
  type BrowserFlow,
  type BrowserOutcome,
  type BrowserUsageEvent,
  type createBrowserReporter,
} from '@visomi-stack/web-shared-observability';
import { trackVisits } from '@visomi-stack/web-shared-observability/visits';

const verificationPaths = {
  email_verify: ['/verify-email'],
  signin_password: ['/sign-in/verify'],
  signin_google: ['/google/verify-email'],
  recovery: ['/recovery/verify', '/recovery/enroll', '/reset-password'],
} satisfies Partial<Record<BrowserFlow, string[]>>;

const usageRoutes = [
  [/^\/(?:home|foundations)$/, 'app_opened'],
  [/^\/(?:auth(?:\/|$)|account$|security(?:\/|$))/, 'auth_opened'],
  [/^\/db-example\/cloud(?:\/|$)/, 'cloud_opened'],
  [/^\/db-example(?:\/[^/]+\/[^/]+\/[^/]+)?$/, 'vault_opened'],
  [/^\/admin\/observability$/, 'observability_opened'],
] as const satisfies readonly [RegExp, BrowserUsageEvent][];

type ActivityTimer = NonNullable<ReturnType<ReturnType<typeof createBrowserReporter>['activityTimer']>>;

function isCancellation(value: unknown): boolean {
  return (
    value === 'AbortError' ||
    value === 'NotAllowedError' ||
    value === 'cancelled' ||
    value === 'stale-operation' ||
    value === 'ERROR_CEREMONY_ABORTED'
  );
}

export function activityFailure(error: unknown, signal?: AbortSignal): BrowserOutcome {
  try {
    if (signal?.aborted) {
      return 'cancelled';
    }

    if (error instanceof Error && isCancellation(error.name)) {
      return 'cancelled';
    }

    const cause = error instanceof Error ? error.cause : undefined;

    if (cause instanceof Error && isCancellation(cause.name)) {
      return 'cancelled';
    }

    if (typeof error === 'object' && error !== null && 'code' in error && isCancellation(error.code)) {
      return 'cancelled';
    }
  } catch {
    // A thrown object can expose getters. Telemetry must preserve the original failure.
  }

  return 'error';
}

export function measureFlow<T>(
  telemetry: BrowserTelemetry | null,
  flow: BrowserFlow,
  work: () => Promise<T>,
  pending?: (value: T) => boolean,
): Promise<T> {
  return telemetry ? telemetry.measureFlow(flow, work, pending) : work();
}

// The browser entrypoint owns initialization; SSR never receives a reporter.
export const BROWSER_ERROR_REPORTER = new InjectionToken<ReturnType<typeof createBrowserReporter>>(
  'BrowserErrorReporter',
);

@Service({ autoProvided: false })
export class BrowserTelemetry {
  private readonly reporter = inject(BROWSER_ERROR_REPORTER, { optional: true });
  private readonly destroyRef = inject(DestroyRef);
  private readonly browser = inject(DOCUMENT).defaultView;

  private readonly router = this.reporter && inject(Router);
  private readonly pendingFlows = new Map<keyof typeof verificationPaths, ActivityTimer>();
  private readonly completedFlowReports = new Set<Promise<void>>();
  private readonly single = this.browser?.location.pathname.startsWith(`${applicationMount}/`);

  private loss = this.createSessionLoss();
  private lastUsageEvent?: BrowserUsageEvent;

  private readonly consentChange = this.reporter?.consent.subscribe(() => {
    this.loss?.refresh();

    if (this.reporter?.consent.permit()) {
      return;
    }

    this.pendingFlows.clear();
    this.lastUsageEvent = undefined;
  });

  private visits?: ReturnType<typeof trackVisits>;

  private readonly navigation = this.router?.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
    if (!this.reporter || !this.browser) {
      return;
    }

    if (event instanceof NavigationStart && this.privatePage(event.url)) {
      this.pause();
    }

    if (!(event instanceof NavigationEnd) || this.privatePage(event.urlAfterRedirects)) {
      return;
    }

    if (this.reporter.paused) {
      this.reporter.setPaused(false);
      this.loss = this.createSessionLoss();
      this.loss?.logout();
    }

    const target = event.urlAfterRedirects.split(/[;?#]/, 1)[0].replace(/\/$/, '');
    const path = this.single ? unmountAuthPath(target) : target;

    if (path === '/sign-in') {
      this.recordSignInNavigation(event.urlAfterRedirects);
    }

    for (const [flow, timer] of this.pendingFlows) {
      if (!verificationPaths[flow].includes(path)) {
        this.pendingFlows.delete(flow);
        void timer({ kind: 'flow', flow, outcome: 'cancelled' });
      }
    }

    this.recordUsage(path);

    if (this.visits) {
      this.visits.update();
    } else {
      this.visits = trackVisits(this.browser, this.reporter.consent, appVisitPage);
    }
  });
  private readonly cleanup = this.destroyRef.onDestroy(() => {
    this.consentChange?.();
    this.visits?.stop();
    this.reporter?.stop();
    this.reporter?.consent.stop();
  });

  get paused(): boolean {
    return this.reporter?.paused === true;
  }

  usage(event: BrowserUsageEvent): void {
    void this.reporter?.sendActivity({ kind: 'usage', event });
  }

  timer() {
    return this.reporter?.activityTimer();
  }

  sessionAuthenticated(active: boolean): void {
    this.loss?.session(active);
  }

  explicitLogout(): void {
    this.loss?.logout();
  }

  async settleFlowReports(): Promise<void> {
    await Promise.allSettled(this.completedFlowReports);
  }

  async measureFlow<T>(flow: BrowserFlow, work: () => Promise<T>, pending?: (value: T) => boolean): Promise<T> {
    const continuing = Object.hasOwn(verificationPaths, flow) ? (flow as keyof typeof verificationPaths) : undefined;
    const previous = continuing && this.pendingFlows.get(continuing);

    if (continuing) {
      this.pendingFlows.delete(continuing);
    }

    const timer = previous ?? this.timer();

    try {
      const result = await work();

      if (timer && continuing && !this.reporter?.paused && pending?.(result)) {
        this.pendingFlows.set(continuing, timer);
      } else {
        const report = timer?.({ kind: 'flow', flow, outcome: 'success' });

        if (report) {
          this.completedFlowReports.add(report);
          const settled = () => this.completedFlowReports.delete(report);

          void report.then(settled, settled);
        }
      }

      return result;
    } catch (error) {
      void timer?.({ kind: 'flow', flow, outcome: activityFailure(error) });

      throw error;
    }
  }

  report(code: Exclude<BrowserErrorCode, 'request_failed'>, error?: unknown): void {
    void this.reporter?.report(code, error);
  }

  private recordUsage(path: string): void {
    if (!this.reporter?.consent.permit()) {
      return;
    }

    const usage = usageRoutes.find(([pattern]) => pattern.test(path))?.[1];

    if (usage && usage !== this.lastUsageEvent) {
      this.usage(usage);
    }

    this.lastUsageEvent = usage;
  }

  private pause(): void {
    this.loss?.logout();
    this.loss = undefined;
    this.visits?.stop();
    this.visits = undefined;
    this.pendingFlows.clear();
    this.lastUsageEvent = undefined;
    this.reporter?.setPaused(true);
  }

  private createSessionLoss() {
    if (this.reporter && !this.reporter.paused && this.browser) {
      return sessionLoss(
        () => this.browser!.sessionStorage,
        () => Boolean(this.reporter?.consent.permit()),
        () => void this.reporter?.sendActivity({ kind: 'session_lost' }),
      );
    }

    return undefined;
  }

  private privatePage(url: string): boolean {
    return Boolean(this.single && isVaultPath(url));
  }

  private recordSignInNavigation(url: string): void {
    if (this.router?.parseUrl(url).queryParams['signedOut'] === '1') {
      this.loss?.logout();
    }

    this.loss?.signIn();
  }
}
