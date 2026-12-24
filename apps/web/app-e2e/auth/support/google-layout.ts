import type { Page } from '@playwright/test';

type Rect = { x: number; y: number; width: number; height: number };
type LayoutShift = PerformanceEntry & {
  value: number;
  sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
};

type Frame = {
  at: number;
  hydrated: boolean;
  parsing: boolean;
  consent: boolean;
  fonts: string[];
  rendered: boolean;
  rects: Record<string, Rect | null>;
};

type LayoutWindow = typeof window & {
  googleLayout: {
    frames: Frame[];
    shifts: { at: number; value: number; sources: { element: string; from: Rect; to: Rect }[] }[];
  };
};

export async function observeGoogleLayout(page: Page, surface: string) {
  await page.addInitScript((path) => {
    const selectors = {
      heading: `app-${path} h1`,
      slot: `app-${path} app-google-button`,
      password: `app-${path} a[href$="/${path}/password"]`,
    };
    const layout: LayoutWindow['googleLayout'] = { frames: [], shifts: [] };

    (window as LayoutWindow).googleLayout = layout;

    // This function runs inside the browser before the document's scripts.
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const rect = ({ x, y, width, height }: DOMRectReadOnly) => ({ x, y, width, height });

    if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries() as LayoutShift[]) {
          layout.shifts.push({
            at: entry.startTime,
            value: entry.value,
            sources: entry.sources.map(({ node, previousRect, currentRect }) => ({
              element: node instanceof Element ? node.localName : (node?.parentElement?.localName ?? ''),
              from: rect(previousRect),
              to: rect(currentRect),
            })),
          });
        }
      }).observe({ type: 'layout-shift', buffered: true });
    }

    function sample() {
      const container = document.querySelector(`app-${path}`);
      const button = container?.querySelector('app-google-button button');
      const rendered =
        button?.getAttribute('data-google-layout-rendered') === 'true' &&
        getComputedStyle(button).visibility === 'visible' &&
        !container?.querySelector('[data-google-skeleton]');
      const rects = Object.fromEntries(
        Object.entries(selectors).map(([name, selector]) => {
          const element = document.querySelector(selector);
          const bounds = element?.getBoundingClientRect();

          return [
            name,
            bounds?.width && bounds.height && getComputedStyle(element!).visibility === 'visible' ? rect(bounds) : null,
          ];
        }),
      );

      if (Object.values(rects).some(Boolean)) {
        layout.frames.push({
          at: performance.now(),
          hydrated: Boolean(container && !container.hasAttribute('ngh')),
          parsing: document.readyState === 'loading',
          consent: Boolean(document.querySelector('app-consent-notice section')),
          fonts: [...document.fonts]
            .filter((face) => face.status === 'loaded')
            .map(({ family, weight }) => `${family} ${weight}`),
          rendered,
          rects,
        });
      }

      if (!rendered) {
        requestAnimationFrame(sample);
      }
    }

    requestAnimationFrame(sample);
  }, surface);

  return {
    mark: (label: string) => page.evaluate((name) => performance.mark(name).startTime, label),
    paint: () =>
      page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      ),
    read: () =>
      page.evaluate(() => ({
        ...(window as LayoutWindow).googleLayout,
        paints: performance.getEntriesByType('paint').map(({ name, startTime }) => ({ name, startTime })),
      })),
  };
}
