import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { busyIndicator } from '../../../ui/feedback/busy-indicator';
import { Loader } from '../../../ui';

@Component({
  selector: 'app-google-progress',
  imports: [Loader],
  templateUrl: './google-progress.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'pointer-events-none absolute inset-0 grid place-items-center' },
})
export class GoogleProgress {
  readonly active = input.required<boolean>();
  protected readonly spinner = busyIndicator(this.active);

  readonly intent = input<'login' | 'link' | 'reauth'>('login');
}
