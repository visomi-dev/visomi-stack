import { DestroyRef, Service, afterNextRender, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import { filter, map, pairwise, skip, startWith } from 'rxjs';

import { isVaultPath } from '@visomi-stack/web-shared-observability';

@Service()
export class Navigation {
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  private readonly rendered = signal(false);
  private readonly startupTransition = signal<[string, string] | undefined>(undefined);
  private readonly routeTransition = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects.split('#')[0]),
      startWith(this.router.url.split('#')[0]),
      pairwise(),
      // The initial navigation establishes the baseline without moving focus.
      skip(this.router.navigated ? 0 : 1),
    ),
  );

  private controller = new AbortController();
  private readonly cleanup = this.destroyRef.onDestroy(() => this.controller.abort());

  private contextId = this.router.currentNavigation()?.id ?? 0;

  readonly leavingVault = computed(() => {
    const destination = this.router.currentNavigation()?.extractedUrl;

    return (
      destination !== undefined && isVaultPath(this.router.url) && !isVaultPath(this.router.serializeUrl(destination))
    );
  });

  /** Keep the vault context alive until the router completes a guarded departure. */
  readonly context = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationStart | NavigationEnd =>
        event instanceof NavigationStart
          ? !this.leavingVault()
          : event instanceof NavigationEnd && event.id !== this.contextId,
      ),
      map((event) => {
        const previous = this.controller;

        this.controller = new AbortController();
        this.contextId = event.id;
        previous.abort();

        return { id: event.id, cancellation: this.controller.signal };
      }),
    ),
    { initialValue: { id: this.contextId, cancellation: this.controller.signal } },
  );

  readonly active = computed(() => this.router.currentNavigation() !== null);
  readonly loading = computed(() => this.rendered() && this.active());
  readonly headingFocus = computed(() => {
    const transition = this.routeTransition();

    if (!this.rendered() || !transition || transition === this.startupTransition()) {
      return null;
    }

    return transition[0] === transition[1] ? null : transition;
  });

  private readonly initialize = afterNextRender(() => {
    this.startupTransition.set(this.routeTransition());
    this.rendered.set(true);
  });
}
