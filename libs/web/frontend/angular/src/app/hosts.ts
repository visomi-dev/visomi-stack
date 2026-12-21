import { DOCUMENT } from '@angular/common';
import { REQUEST_CONTEXT, Service, TransferState, inject, makeStateKey } from '@angular/core';

export type WebOrigins = Record<'site' | 'auth' | 'app' | 'vault', string>;
const originsKey = makeStateKey<WebOrigins | null>('web-origins');

@Service()
export class Hosts {
  private readonly document = inject(DOCUMENT);
  private readonly transfer = inject(TransferState);
  private readonly context = inject(REQUEST_CONTEXT) as { origins?: WebOrigins } | null;

  readonly origins = this.initialize();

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

  private initialize(): WebOrigins | null {
    if (this.context?.origins) {
      this.transfer.set(originsKey, this.context.origins);
    }

    return this.transfer.get(originsKey, null);
  }
}
