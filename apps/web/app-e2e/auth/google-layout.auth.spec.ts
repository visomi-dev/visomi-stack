import { writeFile } from 'node:fs/promises';

import { localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';

import { expect, test } from './support/fixtures';
import { observeGoogleLayout } from './support/google-layout';

import { browserConsentKey } from '@visomi-stack/web-shared-observability';

const { ports } = resolvePorts();
const googleOrigin = localWebOrigins(ports.e2eAuthGoogle).AUTH_ORIGIN;
const scriptUrl = 'https://accounts.google.com/gsi/client?**';
const providerUrl = '**/api/auth/providers';
const mobile = { width: 390, height: 844 };
const desktop = { width: 1280, height: 900 };
const scenarios = [
  { path: 'sign-in', viewport: mobile, locale: 'en', returning: false },
  { path: 'sign-in', viewport: desktop, locale: 'es', returning: false },
  { path: 'sign-up', viewport: mobile, locale: 'es', returning: false },
  { path: 'sign-up', viewport: desktop, locale: 'en', returning: true },
];

const installGoogle = () => {
  Object.defineProperty(window, 'google', {
    value: {
      accounts: {
        id: {
          initialize: () => undefined,
          cancel: () => undefined,
          renderButton: (mount: HTMLElement, options: { width: string }) => {
            const button = document.createElement('button');

            button.textContent = 'Synthetic Google button';
            button.dataset['googleLayoutRendered'] = 'true';
            button.style.width = `${options.width}px`;
            button.style.height = '40px';
            mount.replaceChildren(button);
          },
        },
      },
    },
  });
};

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });

  return { promise, resolve };
}

for (const { path, viewport, locale, returning } of scenarios) {
  test.describe(`${path} ${viewport.width}x${viewport.height} ${locale}`, () => {
    test.use({
      viewport,
      storageState: {
        cookies: [],
        origins: returning
          ? [{ origin: googleOrigin, localStorage: [{ name: browserConsentKey, value: 'reject' }] }]
          : [],
      },
    });

    test(
      'keeps Google layout from first paint with delayed fonts',
      { tag: '@google' },
      async ({ page, browserName }, info) => {
        const url = `${googleOrigin}/${locale}/${path}`;
        const providers = gate();
        const providersRequested = gate();
        const script = gate();
        const fontFiles = gate();
        const fontRequested = gate();
        const marks: Record<string, number> = {};

        await page.route('**/*.{woff,woff2}', async (route) => {
          fontRequested.resolve();

          await fontFiles.promise;

          await route.continue();
        });

        await page.route(providerUrl, async (route) => {
          providersRequested.resolve();

          await providers.promise;

          await route.fulfill({
            json: {
              passkey: true,
              password: true,
              totp: false,
              google: { enabled: true, clientId: 'synthetic-client' },
            },
          });
        });

        await page.route('**/api/auth/google/start', (route) =>
          route.fulfill({
            status: 201,
            json: {
              flowId: '22222222-2222-4222-8222-222222222222',
              expiresAt: '2099-01-01T00:00:00Z',
              nonce: 'synthetic-nonce',
              clientId: 'synthetic-client',
            },
          }),
        );

        await page.route(scriptUrl, async (route) => {
          await script.promise;

          await route.fulfill({ contentType: 'application/javascript', body: `(${installGoogle.toString()})();` });
        });

        const layout = await observeGoogleLayout(page, path);
        const google = page.locator('app-google-button');
        const skeleton = google.locator('[data-google-skeleton]');
        let trace: Awaited<ReturnType<typeof layout.read>>;

        try {
          const response = await page.goto(url, { waitUntil: 'commit' });
          const html = await response!.text();

          expect(html).toMatch(/<app-google-button\b/);
          expect(html).toMatch(/<app-skeleton\b[^>]*data-google-skeleton/);

          await providersRequested.promise;

          await fontRequested.promise;

          await expect(skeleton).toBeVisible();

          await layout.paint();

          const scriptRequest = page.waitForRequest(scriptUrl);
          const providersReleased = await layout.mark('providers released');

          marks['providersReleased'] = providersReleased;
          providers.resolve();

          await scriptRequest;

          await layout.paint();

          const scriptReleased = await layout.mark('script released');

          marks['scriptReleased'] = scriptReleased;
          script.resolve();

          await expect(google.getByRole('button', { name: 'Synthetic Google button' })).toBeVisible();

          await expect(skeleton).toHaveCount(0);

          await layout.paint();

          const sampled = await layout.read();

          trace = sampled;

          // Release the web fonts after sampling the frame that shows the Google button.
          const fontsReleased = await layout.mark('fonts released');

          marks['fontsReleased'] = fontsReleased;
        } finally {
          fontFiles.resolve();
          providers.resolve();
          script.resolve();
        }

        const track = info.outputPath('google-layout.json');

        await writeFile(
          track,
          JSON.stringify({ path, viewport, locale, fonts: 'delayed', returning, browserName, marks, ...trace }),
        );

        await info.attach('Google layout', { path: track, contentType: 'application/json' });

        const beforeProvider = trace.frames.filter(({ at }) => at < marks['providersReleased']);
        const fallbackPainted = beforeProvider.some(({ rects }) => Object.values(rects).every(Boolean));
        const webFontPainted = trace.frames.some(({ fonts }) => fonts.some((font) => /^(Inter|Manrope) \d/.test(font)));

        expect(fallbackPainted, 'fallback frame while fonts are held').toBe(true);
        expect(webFontPainted, 'web fonts stay held through Google rendering').toBe(false);
        expect(trace.frames.at(-1)?.rendered).toBe(true);
        expect(trace.frames.some(({ consent }) => consent)).toBe(!returning);

        for (const element of ['heading', 'slot', 'password']) {
          const first = trace.frames.findIndex((frame) => frame.rects[element]);

          expect(first, `first visible ${element} frame`).toBeGreaterThanOrEqual(0);

          const baseline = trace.frames[first].rects[element]!;
          // Allow up to half a CSS pixel for subpixel rounding, including WebKit's 1/64 px font metrics.
          const changed = trace.frames.slice(first + 1).find(({ rects }) => {
            const rect = rects[element];

            return (
              !rect || (['x', 'y', 'width', 'height'] as const).some((key) => Math.abs(rect[key] - baseline[key]) > 0.5)
            );
          });

          expect(changed, `${element} moved from ${JSON.stringify(baseline)}`).toBeUndefined();
        }
      },
    );
  });
}
