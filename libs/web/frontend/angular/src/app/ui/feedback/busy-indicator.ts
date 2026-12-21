import { effect, signal, untracked, type Signal } from '@angular/core';

export function busyIndicator(active: Signal<boolean>): Signal<boolean> {
  const visible = signal(false);
  let shownAt = 0;

  effect((cleanup) => {
    const busy = active();

    if (busy === untracked(visible)) {
      return;
    }

    const delay = busy ? 300 : Math.max(0, 400 - (performance.now() - shownAt));
    const timeout = setTimeout(() => {
      if (busy) {
        shownAt = performance.now();
      }

      visible.set(busy);
    }, delay);

    cleanup(() => clearTimeout(timeout));
  });

  return visible.asReadonly();
}
