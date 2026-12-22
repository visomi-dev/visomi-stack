import { isPlatformBrowser } from '@angular/common';
import { ApplicationRef, DestroyRef, PLATFORM_ID, inject, provideEnvironmentInitializer } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, take } from 'rxjs';

export function provideInitialNavigationRender() {
  return provideEnvironmentInitializer(() => {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) {
      return;
    }

    const app = inject(ApplicationRef);
    const destroyRef = inject(DestroyRef);

    inject(Router)
      .events.pipe(
        filter((event) => event instanceof NavigationEnd),
        take(1),
        takeUntilDestroyed(destroyRef),
      )
      // Restore bound classes before the browser can paint the static classes written during route activation.
      .subscribe(() => app.tick());
  });
}
