import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  LOCALE_ID,
  afterNextRender,
  inject,
  signal,
} from '@angular/core';

import { Hosts } from '../hosts';
import { Button, Link } from '../ui';

import { BROWSER_ERROR_REPORTER } from './browser-telemetry';

import { browserPrivacyCopy } from '@visomi-stack/web-shared-observability';

@Component({
  selector: 'app-privacy-settings',
  imports: [Button, Link],
  host: { class: 'mx-auto grid w-full max-w-md gap-3 px-5 py-8' },
  template: `
    <h1 class="text-2xl font-semibold">{{ copy.settingsHeading }}</h1>

    <p>{{ copy.revoke }}</p>

    <a appUI [href]="policyUrl">{{ copy.purposeLink }}</a>

    @if (status(); as current) {
      <section class="grid gap-2" [attr.aria-label]="copy.title">
        <div class="flex flex-wrap gap-2">
          <button appUI variant="secondary" type="button" (click)="choose(false)">{{ copy.reject }}</button>

          <button appUI variant="secondary" type="button" [disabled]="current.blocked" (click)="choose(true)">
            {{ copy.accept }}
          </button>
        </div>

        <p role="status">{{ current.blocked ? copy.blocked : current.accepted ? copy.on : copy.off }}</p>
      </section>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PrivacySettings {
  private readonly consent = inject(BROWSER_ERROR_REPORTER, { optional: true })?.consent;
  private readonly destroyRef = inject(DestroyRef);
  private readonly locale = inject(LOCALE_ID).startsWith('es') ? 'es' : 'en';

  protected readonly status = signal<{ accepted: boolean; blocked: boolean } | null>(null);

  protected readonly copy = browserPrivacyCopy[this.locale];
  protected readonly policyUrl = `${inject(Hosts).origins?.site ?? ''}/${this.locale}/privacy/`;

  protected choose(accepted: boolean): void {
    this.consent?.decide(accepted);
  }

  private readonly initialize = afterNextRender(() => {
    const consent = this.consent;

    if (!consent) {
      return;
    }

    const update = () => this.status.set({ accepted: Boolean(consent.permit()), blocked: consent.blocked() });

    update();
    this.destroyRef.onDestroy(consent.subscribe(update));
  });
}
