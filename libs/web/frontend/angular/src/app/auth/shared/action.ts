import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { DestroyRef, Service, afterNextRender, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';

import { Hosts } from '../../hosts';
import { Session } from '../session/session';
import { destination, safeReturnTo } from '../session/navigation';

import { authPath } from '@visomi-stack/web-shared-observability';

@Service({ autoProvided: false })
export class Action {
  private readonly router = inject(Router);
  private readonly hosts = inject(Hosts);
  private readonly location = inject(Location);
  private readonly session = inject(Session);
  private readonly destroyRef = inject(DestroyRef);

  private readonly busyState = signal(true);
  private readonly errorState = signal('');
  private readonly errorFocusState = signal(0);
  private readonly noticeState = signal('');
  private readonly pendingState = signal<string | null>(null);
  private readonly departingAction = signal<{ departure: symbol; name: string } | null>(null);

  readonly busy = computed(() => this.busyState() || this.hosts.departure() !== null);
  readonly pending = computed(() => {
    const action = this.departingAction();

    return action?.departure === this.hosts.departure() ? action.name : this.pendingState();
  });

  readonly error = this.errorState.asReadonly();
  readonly errorFocus = this.errorFocusState.asReadonly();
  readonly notice = this.noticeState.asReadonly();

  setProcessing(active: boolean): void {
    if (this.destroyRef.destroyed) {
      return;
    }

    this.busyState.set(active);
    this.pendingState.set(active ? 'provider' : null);
  }

  setError(message: string): void {
    if (!this.destroyRef.destroyed) {
      this.errorState.set(message);
    }
  }

  setNotice(message: string): void {
    if (!this.destroyRef.destroyed) {
      this.noticeState.set(message);
    }
  }

  reset(): void {
    if (this.destroyRef.destroyed) {
      return;
    }

    this.busyState.set(false);
    this.pendingState.set(null);
    this.errorState.set('');
    this.noticeState.set('');
  }

  async run(work: () => Promise<void>, options: { signal?: AbortSignal; name?: string } = {}): Promise<void> {
    const { signal: abortSignal, name } = options;

    if (this.destroyRef.destroyed || this.busy() || abortSignal?.aborted) {
      return;
    }

    this.busyState.set(true);
    this.pendingState.set(name ?? null);

    try {
      await this.load(work, abortSignal);
    } finally {
      if (!this.destroyRef.destroyed && !abortSignal?.aborted) {
        const departure = this.hosts.departure();

        this.departingAction.set(departure && name ? { departure, name } : null);
        this.busyState.set(false);
        this.pendingState.set(null);
      }
    }
  }

  async load(work: () => Promise<void>, abortSignal?: AbortSignal): Promise<void> {
    if (this.destroyRef.destroyed || abortSignal?.aborted) {
      return;
    }

    this.errorState.set('');
    this.noticeState.set('');

    try {
      await work();
    } catch (error) {
      if (!this.destroyRef.destroyed && !abortSignal?.aborted) {
        await this.handleError(error);
      }
    }
  }

  private async handleError(error: unknown): Promise<void> {
    const code: unknown = error instanceof HttpErrorResponse ? error.error?.error : null;

    switch (code) {
      case 'reauthentication_required': {
        if (this.session.full()) {
          const returnTo = safeReturnTo(this.router.url, this.location.prepareExternalUrl('/'), this.hosts.single);

          const path = this.location.prepareExternalUrl('/reauthenticate');
          const query = returnTo ? `?${new URLSearchParams({ returnTo })}` : '';

          if (this.hosts.single || !this.hosts.navigate((this.hosts.origin('auth') ?? '') + path + query)) {
            await this.router.navigate([authPath('/reauthenticate', this.hosts.single)], {
              queryParams: returnTo ? { returnTo } : {},
            });
          }
        } else {
          this.errorState.set(
            $localize`:@@authRestrictedExpired:This verification can’t continue. Sign out and start recovery again.`,
          );

          this.errorFocusState.update((value) => value + 1);
        }

        break;
      }
      case 'account_verification_required':
      case 'anonymous_session_required':
      case 'authentication_required':
      case 'session_expired':
        await this.session.load(true);

        await this.router.navigateByUrl(authPath(destination(this.session.snapshot()), this.hosts.single));

        break;
      default:
        this.errorState.set(errorMessage(error));
        this.errorFocusState.update((value) => value + 1);
    }
  }

  // Native controls remain disabled until their form bindings are hydrated.
  private readonly initialize = afterNextRender(() => this.busyState.set(false));
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message === 'authentication_unavailable') {
    return $localize`:@@authUnavailable:Sign-in is temporarily unavailable. Try again later.`;
  }

  const passkeyMessage =
    error instanceof DOMException || error instanceof Error ? passkeyErrorMessage(error) : undefined;

  if (passkeyMessage) {
    return passkeyMessage;
  }

  if (error instanceof HttpErrorResponse) {
    const code: unknown = error.error?.error;

    if (error.status === 0) {
      return $localize`:@@authNetworkError:We couldn’t connect to the sign-in service. Check your connection and try again.`;
    }

    if (error.status >= 500) {
      return $localize`:@@authUnavailable:Sign-in is temporarily unavailable. Try again later.`;
    }

    if (error.status === 429) {
      return $localize`:@@authRateLimited:Too many attempts. Wait a moment and try again.`;
    }

    if (code === 'csrf_invalid') {
      return $localize`:@@authCsrf:Your session changed. Try again.`;
    }

    if (error.status === 409) {
      return $localize`:@@authConflict:We couldn’t make this change. Keep a working sign-in method, refresh the page, and try again.`;
    }

    return $localize`:@@authProofInvalid:We couldn’t verify these details. Check them and try again. If the request expired, start again.`;
  }

  return $localize`:@@authOperationFailed:We couldn’t complete this action. Try again or choose another method.`;
}

function passkeyErrorMessage(error: Error): string | undefined {
  switch (error.name) {
    case 'InvalidStateError':
      return $localize`:@@authPasskeyAlreadyRegistered:This device already has a passkey for this account. To add another, use a different device or passkey provider.`;
    case 'NotAllowedError':
      return $localize`:@@authPasskeyIncomplete:The passkey request didn’t complete. Try again, use a different device or passkey provider, or choose another way to sign in.`;
    case 'AbortError':
      return $localize`:@@authCancelled:The request was canceled. Try again or choose another way to sign in.`;
    case 'SecurityError':
    case 'NotSupportedError':
      return passkeyUnavailable();
    default:
      return error.message === 'passkey_unavailable' ? passkeyUnavailable() : undefined;
  }
}

function passkeyUnavailable(): string {
  return $localize`:@@authPasskeyUnavailable:You can’t use a passkey in this browser or at this address. Choose another way to sign in.`;
}
