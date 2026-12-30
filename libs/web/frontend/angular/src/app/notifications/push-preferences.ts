import { APP_BASE_HREF, DOCUMENT } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Service, afterNextRender, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom, from, fromEvent, takeUntil, timeout } from 'rxjs';

import { Session } from '../auth/session/session';
import { Hosts } from '../hosts';

import { applicationKey, pushSupport, usesApplicationKey } from './browser-push';
import { isNoticeKind, pushDefinition } from './push-definition';

const endpoint = '/api/notifications/push';
const requestOptions = { timeout: 8000, transferCache: false } as const;

type Status = { publicKey: string; subscription: { endpoint: string; locale: 'en' | 'es' } | null };
type DeviceId = (ownerId: string, signal: AbortSignal) => Promise<string | undefined>;
type Context = {
  ownerId: string;
  cancel: AbortSignal;
  registration?: ServiceWorkerRegistration;
  status?: Status;
};

@Service()
export class PushPreferences {
  private readonly document = inject(DOCUMENT);
  private readonly base = inject(APP_BASE_HREF, { optional: true }) ?? '/en/';
  private readonly hosts = inject(Hosts);
  private readonly router = inject(Router);
  private readonly session = inject(Session);
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);

  private readonly view = signal<(Window & typeof globalThis) | null>(null);

  private context?: Context;

  readonly availability = signal<'checking' | 'available' | 'unavailable'>('checking');
  readonly permission = signal<NotificationPermission>('default');
  readonly ready = signal(false);
  readonly busy = signal(false);
  readonly on = signal(false);
  readonly feedback = signal<'error' | 'expired' | 'sent' | null>(null);

  readonly visible = computed(() => this.availability() === 'available');

  readonly support = signal<ReturnType<typeof pushSupport>>('unsupported');

  toggle(deviceId: DeviceId): void {
    const context = this.context;
    const view = this.view();

    if (!context?.status || !view || !this.ready() || this.busy()) {
      return;
    }

    const { status } = context;
    const turnOn = !this.on();

    if (!turnOn && !context.registration) {
      return;
    }

    void this.run(context, async () => {
      if (turnOn && view.Notification.permission !== 'granted') {
        // Call from the native switch event while browser activation is still available.
        const permission = await view.Notification.requestPermission();

        context.cancel.throwIfAborted();
        this.permission.set(permission);

        if (permission !== 'granted') {
          return;
        }
      }

      const registration = await this.register(view, context);
      const prior = await registration.pushManager.getSubscription();

      context.cancel.throwIfAborted();

      if (!turnOn) {
        await this.request(context, 'DELETE');

        context.status = { ...status, subscription: null };
        this.on.set(false);

        await prior?.unsubscribe();

        return;
      }

      await this.enroll(context, registration, status, prior, deviceId);
    });
  }

  sendTest(): void {
    const context = this.context;

    if (!context || !this.on() || this.busy()) {
      return;
    }

    void this.run(context, async () => {
      try {
        await this.request(context, 'POST', `${endpoint}/test`, {});

        this.feedback.set('sent');
      } catch (error) {
        context.cancel.throwIfAborted();

        if (!(error instanceof HttpErrorResponse) || ![404, 410].includes(error.status)) {
          throw error;
        }

        this.on.set(false);
        this.feedback.set('expired');

        const local = await context.registration?.pushManager.getSubscription();

        context.cancel.throwIfAborted();

        await local?.unsubscribe().catch(() => undefined);
      }
    });
  }

  refresh(): void {
    const context = this.context;
    const view = this.view();

    if (!context || !view || this.busy()) {
      return;
    }

    const support = pushSupport(view);

    this.support.set(support);
    this.permission.set(view.Notification?.permission ?? 'default');

    void this.run(context, () => this.refreshStatus(context, view, support), false);
  }

  private async refreshStatus(
    context: Context,
    view: Window & typeof globalThis,
    support: ReturnType<typeof pushSupport>,
  ): Promise<void> {
    let status: Status;

    try {
      const result = await this.request<Status>(context, 'GET');

      status = result;
    } catch (error) {
      context.cancel.throwIfAborted();

      if (error instanceof HttpErrorResponse && error.error?.error === 'push_unavailable') {
        this.availability.set('unavailable');
        this.ready.set(false);
        this.on.set(false);

        return;
      }

      throw error;
    }

    context.status = status;
    this.availability.set('available');

    if (support === 'available' && view.Notification.permission === 'granted') {
      await this.register(view, context);
    }

    const permission = view.Notification?.permission ?? 'default';

    this.permission.set(permission);

    if (support !== 'available' || permission === 'denied') {
      this.ready.set(false);
      this.on.set(false);

      return;
    }

    await this.reconcile(context, permission === 'granted' ? context.registration : undefined, status);
  }

  private async register(view: Window, context: Context): Promise<ServiceWorkerRegistration> {
    if (context.registration) {
      return context.registration;
    }

    const { cancel } = context;
    const workers = view.navigator.serviceWorker;
    const scope = new URL(this.base, view.location.origin);
    const url = new URL('push-worker.js', scope);
    const registration = await workers.register(url, { scope: scope.href, updateViaCache: 'none' });

    cancel.throwIfAborted();

    const ready = registration.active
      ? registration
      : firstValueFrom(from(workers.ready).pipe(timeout(8000), takeUntil(fromEvent(cancel, 'abort'))));
    const active = await ready;

    cancel.throwIfAborted();

    if (active.scope !== scope.href || active.active?.scriptURL !== url.href) {
      throw new Error('push_registration_invalid');
    }

    context.registration = active;

    return active;
  }

  private async reconcile(
    context: Context,
    registration: ServiceWorkerRegistration | undefined,
    status: Status,
  ): Promise<void> {
    const subscription = await registration?.pushManager.getSubscription();
    const local = subscription ?? null;

    context.cancel.throwIfAborted();

    const on = Boolean(
      local && local.endpoint === status.subscription?.endpoint && usesApplicationKey(local, status.publicKey),
    );
    const expired = this.on() || this.feedback() === 'expired';

    this.on.set(on);
    this.ready.set(true);

    if (!on && (status.subscription || expired)) {
      this.feedback.set('expired');
    } else if (!status.subscription && local) {
      // A restored browser endpoint needs opt-in from this session.
      await local.unsubscribe();

      context.cancel.throwIfAborted();
    }

    if ((on && this.feedback() === 'expired') || this.feedback() === 'error') {
      this.feedback.set(null);
    }
  }

  private async enroll(
    context: Context,
    registration: ServiceWorkerRegistration,
    status: Status,
    prior: PushSubscription | null,
    deviceId: DeviceId,
  ): Promise<void> {
    const existing = prior && usesApplicationKey(prior, status.publicKey) ? prior : null;

    if (prior && !existing) {
      await prior.unsubscribe();
    }

    context.cancel.throwIfAborted();

    const subscribe = () =>
      registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationKey(status.publicKey),
      });
    const local = await (existing ?? subscribe());
    const locale = this.base.endsWith('/es/') ? 'es' : 'en';

    try {
      context.cancel.throwIfAborted();

      const vaultDeviceId = await deviceId(context.ownerId, context.cancel);

      await this.request(context, 'PUT', endpoint, {
        endpoint: local.endpoint,
        keys: local.toJSON().keys,
        locale,
        ...(vaultDeviceId ? { vaultDeviceId } : {}),
      });
    } catch (error) {
      if (!existing && !context.cancel.aborted) {
        await local.unsubscribe().catch(() => undefined);
      }

      throw error;
    }

    context.status = { ...status, subscription: { endpoint: local.endpoint, locale } };
    this.on.set(true);

    await this.removeOtherLocale(context.cancel);
  }

  private async removeOtherLocale(cancel: AbortSignal): Promise<void> {
    const view = this.view();

    if (!view) {
      return;
    }

    const base = this.base.endsWith('/es/') ? this.base.replace(/es\/$/, 'en/') : this.base.replace(/en\/$/, 'es/');
    const url = new URL(base, view.location.origin);

    try {
      const registration = await view.navigator.serviceWorker.getRegistration(url.href);

      cancel.throwIfAborted();

      if (registration?.scope === url.href && registration.active?.scriptURL === new URL('push-worker.js', url).href) {
        const subscription = await registration.pushManager.getSubscription();

        cancel.throwIfAborted();

        await subscription?.unsubscribe();
      }
    } catch {
      // The server has already replaced the previous session row.
    }
  }

  private async request<T>(context: Context, method: string, url = endpoint, body?: unknown): Promise<T> {
    context.cancel.throwIfAborted();

    const result = await firstValueFrom(
      this.http
        .request<T>(method, url, { ...requestOptions, body })
        .pipe(takeUntil(fromEvent(context.cancel, 'abort'))),
    );

    context.cancel.throwIfAborted();

    return result;
  }

  private async run(context: Context, action: () => Promise<void>, clearFeedback = true): Promise<void> {
    this.busy.set(true);

    if (clearFeedback) {
      this.feedback.set(null);
    }

    try {
      await action();
    } catch {
      if (!context.cancel.aborted) {
        this.feedback.set('error');
      }
    } finally {
      if (this.context === context) {
        this.busy.set(false);
      }
    }
  }

  private readonly browserEvents = afterNextRender(() => {
    const view = this.document.defaultView;

    if (!view || !this.hosts.isCurrent('vault')) {
      return;
    }

    const stop = new AbortController();
    const options = { signal: stop.signal };
    const worker = new URL(`${this.base}push-worker.js`, view.location.origin).href;

    view.addEventListener('focus', () => this.refresh(), options);
    view.addEventListener('online', () => this.refresh(), options);
    this.document.addEventListener(
      'visibilitychange',
      () => {
        if (this.document.visibilityState === 'visible') {
          this.refresh();
        }
      },
      options,
    );

    view.navigator.serviceWorker?.addEventListener(
      'message',
      ({ source, data, ports }: MessageEvent) => {
        if (!source || !('scriptURL' in source) || source.scriptURL !== worker || !this.session.full()) {
          return;
        }

        if (data?.type === 'stack:push-changed') {
          this.refresh();
        }

        const kind: unknown = data?.kind;

        if (data?.type !== 'stack:push-open' || !isNoticeKind(kind)) {
          return;
        }

        const path = this.hosts.vaultPath(pushDefinition.notices[kind].path);

        ports[0]?.postMessage(true);
        ports[0]?.close();
        void this.router.navigateByUrl(path).catch(() => undefined);
      },
      options,
    );

    this.destroy.onDestroy(() => stop.abort());
    this.view.set(view);
  });

  private readonly trackSession = effect(() => {
    this.session.operationVersion();
    const ownerId = this.session.full() ? this.session.user()?.id : undefined;

    if (!this.view() || !ownerId) {
      const previous = this.context?.registration;

      if (previous && this.session.snapshot().access === 'anonymous') {
        void previous.pushManager
          .getSubscription()
          .then((local) => (this.session.snapshot().access === 'anonymous' ? local?.unsubscribe() : undefined))
          .catch(() => undefined);
      }

      this.context = undefined;
      this.availability.set('checking');
      this.ready.set(false);
      this.busy.set(false);
      this.on.set(false);
      this.feedback.set(null);

      return;
    }

    this.context = { ownerId, cancel: this.session.cancellation() };
    this.availability.set('checking');
    this.ready.set(false);
    this.busy.set(false);
    this.on.set(false);
    this.feedback.set(null);
    untracked(() => this.refresh());
  });
}
