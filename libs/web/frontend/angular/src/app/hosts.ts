import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  REQUEST_CONTEXT,
  Service,
  TransferState,
  afterNextRender,
  inject,
  makeStateKey,
  signal,
} from '@angular/core';

export type WebOrigins = Record<'site' | 'auth' | 'app' | 'vault', string>;
const originsKey = makeStateKey<WebOrigins | null>('web-origins');

// Browser Stop and stalled requests do not notify the document that is still on screen.
const departureTimeoutMs = 10_000;

@Service()
export class Hosts {
  private readonly document = inject(DOCUMENT);
  private readonly transfer = inject(TransferState);
  private readonly context = inject(REQUEST_CONTEXT) as { origins?: WebOrigins } | null;
  private readonly destroyRef = inject(DestroyRef);

  private readonly departureState = signal<symbol | null>(null);

  private readonly cleanup = this.destroyRef.onDestroy(() => this.clearDeparture());

  private departureTimer: ReturnType<typeof setTimeout> | undefined;

  readonly origins = this.initialize();
  readonly departure = this.departureState.asReadonly();

  isCurrent(surface: keyof WebOrigins): boolean {
    const current = this.document.location?.origin;

    return current !== undefined && current === this.origins?.[surface];
  }

  navigate(url: string): boolean {
    const view = this.document.defaultView;

    if (!view || !this.origins) {
      return false;
    }

    view.location.assign(url);

    return true;
  }

  navigateWithProgress(url: string): boolean {
    if (this.departureState()) {
      return true;
    }

    if (!this.navigate(url)) {
      return false;
    }

    const departure = Symbol();

    this.departureState.set(departure);
    this.departureTimer = setTimeout(() => {
      if (this.departureState() === departure) {
        this.clearDeparture();
      }
    }, departureTimeoutMs);

    return true;
  }

  private clearDeparture(): void {
    clearTimeout(this.departureTimer);
    this.departureTimer = undefined;
    this.departureState.set(null);
  }

  private initialize(): WebOrigins | null {
    if (this.context?.origins) {
      this.transfer.set(originsKey, this.context.origins);
    }

    return this.transfer.get(originsKey, null);
  }

  private readonly restoreAfterNavigation = afterNextRender(() => {
    const view = this.document.defaultView;
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) {
        this.clearDeparture();
      }
    };

    view?.addEventListener('pageshow', restore);
    this.destroyRef.onDestroy(() => view?.removeEventListener('pageshow', restore));
  });
}
