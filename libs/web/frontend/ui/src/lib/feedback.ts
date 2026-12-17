import { toneClasses, type Tone } from './data';

export const alert = {
  classes({ tone = 'accent' }: { tone?: Tone } = {}): string {
    return ['grid gap-2 rounded-xl border p-4 text-sm leading-6', toneClasses[tone]].join(' ');
  },
} as const;
export const loader = {
  classes({ variant = 'inline' }: { variant?: 'inline' | 'centered' } = {}): string {
    return [
      'ui-loader inline-block shrink-0 text-blue-600 dark:text-blue-400',
      variant === 'centered' ? 'size-14' : 'size-5',
    ].join(' ');
  },
} as const;

const skeletonShapes = {
  line: 'block h-4',
  block: 'block min-h-11',
  card: 'grid min-h-24 content-start gap-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800',
  row: 'grid min-h-9 grid-cols-3 items-center gap-4 border-b border-zinc-200 px-3 dark:border-zinc-800',
  chart: 'flex h-32 items-end gap-3 border-b border-zinc-200 px-3 dark:border-zinc-800',
} as const;

export type SkeletonShape = keyof typeof skeletonShapes;

export const skeleton = {
  classes({ shape = 'line' }: { shape?: SkeletonShape } = {}): string {
    const surface = shape === 'line' || shape === 'block' ? 'ui-skeleton rounded-md' : '';

    return ['pointer-events-none', skeletonShapes[shape], surface].join(' ');
  },
} as const;
