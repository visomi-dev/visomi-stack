import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { skeleton, type SkeletonShape } from '@visomi-stack/web-frontend-ui';

@Component({
  selector: 'app-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'classes()', 'aria-hidden': 'true' },
  template: `
    @switch (shape()) {
      @case ('card') {
        <span class="h-5 w-2/5 ui-skeleton rounded-md"></span>

        <span class="h-4 w-4/5 ui-skeleton rounded-md"></span>

        <span class="h-4 w-3/5 ui-skeleton rounded-md"></span>
      }
      @case ('row') {
        <span class="h-4 ui-skeleton rounded-md"></span>

        <span class="h-4 ui-skeleton rounded-md"></span>

        <span class="h-4 ui-skeleton rounded-md"></span>
      }
      @case ('chart') {
        @for (height of chartBars; track $index) {
          <span class="flex-1 ui-skeleton rounded-t-md" [class]="height"></span>
        }
      }
    }
  `,
})
export class Skeleton {
  readonly shape = input<SkeletonShape>('line');
  protected readonly classes = computed(() => skeleton.classes({ shape: this.shape() }));

  protected readonly chartBars = [
    'h-[28%]',
    'h-[44%]',
    'h-[37%]',
    'h-[58%]',
    'h-[49%]',
    'h-[72%]',
    'h-[61%]',
    'h-[83%]',
  ];
}
