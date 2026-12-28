import type { ErrorHandler } from '@angular/core';
import { REQUEST, Service, inject } from '@angular/core';

import { applicationMount, isVaultPath } from '@visomi-stack/web-shared-observability';

@Service({ autoProvided: false })
export class ServerErrors implements ErrorHandler {
  private readonly request = inject(REQUEST, { optional: true });

  private readonly privatePage =
    this.request?.headers.get('x-forwarded-prefix') === applicationMount &&
    isVaultPath(applicationMount + new URL(this.request.url).pathname);

  handleError(_error: unknown): void {
    if (this.privatePage) {
      return;
    }

    console.error('{"event":"app.render_failed"}');
  }
}
