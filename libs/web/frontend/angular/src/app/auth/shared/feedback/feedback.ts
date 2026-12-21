import type { ElementRef } from '@angular/core';
import { Component, afterRenderEffect, computed, input, viewChild } from '@angular/core';

import { Alert } from '../../../ui';
import type { Action } from '../action';

@Component({
  selector: 'app-auth-feedback',
  imports: [Alert],
  templateUrl: './feedback.html',
  host: {
    class: 'block min-w-0 space-y-3',
    '[class.sr-only]': '!action().error() && !action().notice()',
  },
})
export class AuthFeedback {
  private readonly alert = viewChild<ElementRef<HTMLElement>>('error');

  private focusedAction: Action | null = null;
  private focusedVersion = 0;

  readonly action = input.required<Action>();
  readonly announce = input(true);

  protected readonly announcing = computed(() => {
    const pending = this.action().pending();

    return this.announce() && pending !== null && !['provider', 'load'].includes(pending);
  });

  private readonly renderEffect = afterRenderEffect({
    write: () => {
      const action = this.action();
      const version = action.errorFocus();
      const alert = this.alert();

      if (!(version && alert && (action !== this.focusedAction || version !== this.focusedVersion))) {
        return;
      }

      this.focusedAction = action;
      this.focusedVersion = version;
      alert.nativeElement.focus();
    },
  });
}
