import type { Page } from '@playwright/test';

import { authPage, expect, test, password, openAccount, setAccountRole, signup } from './support/fixtures';

for (const locale of ['en', 'es'] as const) {
  for (const method of ['passkey', 'password'] as const) {
    const suffix = method === 'password' ? '/password' : '';
    const endpoint = method === 'passkey' ? 'passkeys/authentication/options' : 'password/sign-in';
    const labels = {
      en: { passkey: 'Sign in with a passkey', password: 'Sign in' },
      es: { passkey: 'Iniciar sesión con una clave de acceso', password: 'Iniciar sesión' },
    } as const;
    const name = labels[locale][method];
    const prepare =
      method === 'password'
        ? async (page: Page) => {
            await page
              .getByLabel(locale === 'en' ? 'Email address' : 'Correo electrónico', { exact: true })
              .fill('loading@example.test');

            await page.locator('#account-password').fill(password);
          }
        : undefined;

    test(
      `${locale} ${method} sign-in keeps progress inside the active button`,
      { tag: '@sign-in' },
      async ({ page, browserName }, info) => {
        // eslint-disable-next-line playwright/no-skipped-test -- Match the existing Chromium-only WebAuthn coverage.
        test.skip(method === 'passkey' && browserName !== 'chromium', 'Passkey browser coverage uses Chromium.');
        const failures: string[] = [];

        page.on('pageerror', (error) => failures.push(error.name));
        page.on('console', (message) => {
          if (message.type() === 'error') {
            failures.push(message.text());
          }
        });

        await page.setViewportSize({ width: 390, height: 844 });

        await page.emulateMedia({ reducedMotion: 'no-preference' });

        await page.goto(authPage(`/${locale}/sign-in${suffix}`));

        await prepare?.(page);

        const button = page.getByRole('button', { name, exact: true });

        await expect(button).toBeEnabled();

        await page.evaluate(() => document.fonts.ready);

        const before = await button.boundingBox();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let requests = 0;

        await page.route(`**/api/auth/${endpoint}`, async (route) => {
          requests++;

          await gate;

          await route.fulfill({ status: 400, json: { error: 'invalid_credentials' } });
        });

        try {
          await button.click();

          await expect(button).toHaveAttribute('aria-busy', 'true');

          await expect(button).toBeDisabled();

          await expect(button).toBeFocused();

          await expect(page.locator('button[aria-busy="true"]')).toHaveCount(1);

          await expect(button).toHaveAttribute('data-busy-spinner', 'true');

          await expect(button).toHaveText(name);

          await expect.poll(() => requests).toBe(1);

          const spinner = await button.evaluate((element) => {
            const style = getComputedStyle(element, '::after');

            return {
              content: style.content,
              width: style.width,
              height: style.height,
              mask: style.maskImage,
              ink: style.backgroundColor,
              color: getComputedStyle(element).color,
            };
          });

          expect(spinner.content).toBe('""');
          expect(spinner.width).toBe('16px');
          expect(spinner.height).toBe('16px');
          expect(spinner.mask).toContain('visomi-loader-smil');
          expect(spinner.ink).toBe(spinner.color);
          const during = await button.boundingBox();

          expect(during?.width).toBe(before?.width);
          expect(during?.height).toBe(before?.height);
          const feedback = page
            .locator('app-auth-feedback')
            .filter({ has: page.locator('[aria-live="polite"]').filter({ hasText: /Working|Procesando/ }) });

          await expect(feedback).toHaveClass(/sr-only/);

          await expect(page.locator('app-auth-feedback [appUI="loader"]')).toHaveCount(0);

          expect(failures).toEqual([]);
          const firstFrame = await button.screenshot({ caret: 'initial' });

          await expect
            .poll(async () => {
              const frame = await button.screenshot({ caret: 'initial' });

              return !frame.equals(firstFrame);
            })
            .toBe(true);

          await page.screenshot({ path: info.outputPath(`${locale}-${method}-loading.png`), caret: 'initial' });

          await page.emulateMedia({ reducedMotion: 'reduce' });

          const reducedMask = await button.evaluate((element) => getComputedStyle(element, '::after').maskImage);

          expect(reducedMask).toContain('isotype');

          await page.screenshot({ path: info.outputPath(`${locale}-${method}-static.png`), caret: 'initial' });

          await button.evaluate((element: HTMLButtonElement) => element.click());

          expect(requests).toBe(1);
        } finally {
          release();
        }

        await expect(button).toBeEnabled();

        await expect(button).toHaveAttribute('aria-busy', 'false');

        await expect(page.locator('[data-action-error]')).toBeFocused();

        const stopped = await button.evaluate((element) => getComputedStyle(element, '::after').visibility);

        expect(stopped).toBe('hidden');
      },
    );
  }
}

for (const screen of [
  {
    title: 'Sessions',
    area: { tag: '@session' },
    path: '/en/security/sessions',
    url: /\/api\/auth\/sessions$/,
    loading: 'Loading sessions…',
    loaded: 'Current session',
    shape: 'card',
    prepare: async (page: Page) => {
      await signup(page);
    },
  },
  {
    title: 'Observability',
    area: { tag: '@observability' },
    path: '/en/admin/observability',
    url: /\/api\/admin\/observability\?/,
    loading: 'Loading telemetry…',
    loaded: 'Backend debugging',
    shape: 'chart',
    prepare: async (page: Page) => {
      const email = await signup(page);

      await setAccountRole(email, 'admin');
    },
  },
]) {
  test(`${screen.title} renders content-shaped skeletons while its data loads`, screen.area, async ({ page }) => {
    await screen.prepare(page);

    await page.emulateMedia({ reducedMotion: 'reduce' });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await page.route(screen.url, async (route) => {
      await gate;

      await route.continue();
    });

    try {
      await page.goto(screen.path);

      await expect(page.getByRole('heading', { name: screen.title, level: 1 })).toBeVisible();

      const busy = page.locator('main [aria-busy="true"]').filter({ has: page.locator('app-skeleton') });
      const skeleton = busy.locator(`app-skeleton[shape="${screen.shape}"]`).first();

      await expect(busy).toBeVisible();

      await expect(skeleton).toBeVisible();

      await expect(skeleton).toHaveAttribute('aria-hidden', 'true');

      const paint = skeleton.locator('span').first();

      await expect(paint).toHaveCSS('animation-name', 'none');

      await expect(page.locator('[aria-live="polite"].sr-only').filter({ hasText: screen.loading })).toHaveCount(1);

      await expect(busy.locator('[appUI="loader"]')).toHaveCount(0);
    } finally {
      release();
    }

    await expect(page.locator('main app-skeleton')).toHaveCount(0);

    await expect(page.getByRole('heading', { name: screen.loaded, exact: true })).toBeVisible();
  });
}

for (const width of [1280, 375]) {
  test(`the ${width}px account menu keeps progress in the sign-out button`, { tag: '@session' }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });

    await signup(page);

    const menu = await openAccount(page);
    const button = menu.getByRole('button', { name: 'Sign out', exact: true });
    const initialSize = await button.boundingBox();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    await page.route('**/api/auth/logout', async (route) => {
      await gate;

      await route.continue();
    });

    try {
      await button.click();

      await expect(button).toBeFocused();

      await expect(button).toBeDisabled();

      await expect(button).toHaveAttribute('aria-busy', 'true');

      await expect(button).toHaveAttribute('data-busy-spinner', 'true');

      await expect(page.locator('button[aria-busy="true"]')).toHaveCount(1);

      await expect(menu.locator('[aria-live="polite"]')).toHaveText('Working…');

      const busySize = await button.boundingBox();

      expect(busySize?.width).toBe(initialSize?.width);
    } finally {
      release();
    }

    await expect(page.getByRole('heading', { name: 'Sign-in options', exact: true })).toBeVisible();
  });
}
