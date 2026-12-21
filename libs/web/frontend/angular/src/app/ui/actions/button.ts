import {
  afterNextRender,
  booleanAttribute,
  computed,
  DestroyRef,
  Directive,
  ElementRef,
  inject,
  input,
} from '@angular/core';

import { busyIndicator } from '../feedback/busy-indicator';

import { button, type ButtonSize, type ButtonVariant } from '@visomi-stack/web-frontend-ui';

@Directive({
  selector: 'button[appUI]:not([appUI=nav-item])',
  host: {
    type: 'button',
    '[class]': 'classes()',
  },
})
export class Button {
  readonly variant = input<ButtonVariant>('primary');
  readonly size = input<ButtonSize>('md');

  protected readonly classes = computed(() => button.classes({ variant: this.variant(), size: this.size() }));
}

@Directive({
  selector: 'button[appUI][busy]:not([appUI=nav-item])',
  host: {
    '[disabled]': 'disabled() && !isBusy()',
    '[attr.aria-busy]': 'isBusy()',
    '[attr.aria-disabled]': 'isBusy() ? true : null',
    '[attr.data-busy-spinner]': 'spinner()',
  },
})
export class BusyButton {
  private readonly destroy = inject(DestroyRef);

  private readonly element = inject<ElementRef<HTMLButtonElement>>(ElementRef);

  readonly busy = input.required<boolean>();
  protected readonly spinner = busyIndicator(this.busy);

  protected readonly isBusy = computed(() => this.busy() || this.spinner());

  readonly disabled = input(false, { transform: booleanAttribute });

  // Capture activation before either a click handler or the native submit can run.
  private readonly guardActivation = afterNextRender(() => {
    const controller = new AbortController();

    this.element.nativeElement.addEventListener(
      'click',
      (event) => {
        if (!this.isBusy()) {
          return;
        }

        event.preventDefault();
        event.stopImmediatePropagation();
      },
      { capture: true, signal: controller.signal },
    );

    this.destroy.onDestroy(() => controller.abort());
  });
}
