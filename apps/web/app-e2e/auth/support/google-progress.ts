import type { Page } from '@playwright/test';

type ProgressView = {
  progress: (string | undefined)[];
  headingFocused: boolean;
  descriptionVisible: boolean;
  loaderVisible: boolean;
  headerLayout: number[][];
  mainButtons: string[];
  outsideButtons: string[];
};

type ProgressWindow = Window &
  typeof globalThis & {
    readGoogleProgress: () => ProgressView;
    reportGoogleProgress: (view: ProgressView) => Promise<void>;
  };

export async function observeGoogleProgress(page: Page, browserName: string) {
  const reportFrames = browserName === 'chromium';
  let latest: ProgressView | undefined;
  let frame = 0;

  if (reportFrames) {
    await page.exposeFunction('reportGoogleProgress', (view: ProgressView) => {
      latest = view;
      frame++;
    });
  }

  const initial = await page.evaluate((report) => {
    const browser = window as ProgressWindow;

    browser.readGoogleProgress = () => {
      const heading = document.querySelector('main h1')!;
      const header = heading.parentElement!;
      const description = header.querySelector('p')!;
      const headerBounds = header.getBoundingClientRect();
      const loader = document.querySelector('app-google-progress [appui="loader"]')!;
      const liveRegions = [...document.querySelectorAll('app-google-progress [aria-live="polite"]')];
      const buttons = [...document.querySelectorAll('button')]
        .filter((button) => button.checkVisibility({ visibilityProperty: true }))
        .map((button) => ({
          inMain: Boolean(button.closest('main')),
          label: button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '',
        }));

      return {
        progress: liveRegions
          .filter((region) => region.checkVisibility({ visibilityProperty: true }))
          .map((region) => region.textContent?.trim()),
        headingFocused: document.activeElement === heading,
        descriptionVisible: description.checkVisibility({ visibilityProperty: true }),
        loaderVisible: loader.checkVisibility({ visibilityProperty: true }),
        headerLayout: [header, heading, description].map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();

          return [x - headerBounds.x, y - headerBounds.y, width, height];
        }),
        mainButtons: buttons.filter((button) => button.inMain).map((button) => button.label),
        outsideButtons: buttons.filter((button) => !button.inMain).map((button) => button.label),
      };
    };

    if (report) {
      // Chromium defers evaluation from Playwright while the document request is pending.
      const sample = () => {
        void browser.reportGoogleProgress(browser.readGoogleProgress());
        requestAnimationFrame(sample);
      };

      requestAnimationFrame(sample);
    }

    return browser.readGoogleProgress();
  }, reportFrames);

  return {
    initial,
    sample() {
      const before = frame;

      return reportFrames
        ? () => (frame > before + 1 ? latest : undefined)
        : () => page.evaluate(() => (window as ProgressWindow).readGoogleProgress());
    },
    async stopChromiumNavigation() {
      if (!reportFrames) {
        return;
      }

      // An intercepted provisional navigation can leave Playwright waiting in Chromium.
      const session = await page.context().newCDPSession(page);

      try {
        await session.send('Page.stopLoading');
      } finally {
        await session.detach();
      }
    },
  };
}
