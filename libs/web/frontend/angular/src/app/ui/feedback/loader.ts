import { computed, Directive, input } from '@angular/core';

import { loader as styles } from '@visomi-stack/web-frontend-ui';

@Directive({
  selector: 'span[appUI=loader]',
  host: { '[class]': 'classes()', 'aria-hidden': 'true' },
})
export class Loader {
  readonly variant = input<'inline' | 'centered'>('inline');
  protected readonly classes = computed(() => styles.classes({ variant: this.variant() }));
}
