import { expect, test } from '@playwright/test';

const area = { tag: ['@site-pages', '@gateway'] };
const policies = [
  {
    locale: 'en',
    title: 'Privacy policy',
    settings: 'Privacy settings',
    toc: 'On this page',
    section: 'Sign in with Google',
    alternativeLabel: 'Español',
    alternativeLocale: 'es',
    alternativeTitle: 'Política de privacidad',
  },
  {
    locale: 'es',
    title: 'Política de privacidad',
    settings: 'Configuración de privacidad',
    toc: 'En esta página',
    section: 'Inicio de sesión con Google',
    alternativeLabel: 'English',
    alternativeLocale: 'en',
    alternativeTitle: 'Privacy policy',
  },
] as const;

for (const policy of policies) {
  const path = `/${policy.locale}/privacy-policy`;

  test(`${policy.locale} serves the exact policy URL through the gateway`, area, async ({ request }) => {
    const response = await request.get(path, { maxRedirects: 0 });
    const body = await response.text();
    const openingMarker = body.indexOf('<!--email_off-->');
    const closingMarker = body.indexOf('<!--/email_off-->');
    const mailto = 'mailto:hi@visomi.dev';

    expect(response.status()).toBe(200);
    expect(response.headers()['location']).toBeUndefined();
    expect(body).toContain(policy.title);
    expect(openingMarker).toBeGreaterThanOrEqual(0);
    expect(body.indexOf(mailto)).toBeGreaterThan(openingMarker);
    expect(closingMarker).toBeGreaterThan(body.lastIndexOf(mailto));
    expect(body).toContain('>hi@visomi.dev</a>');
  });

  for (const width of [320, 390]) {
    test(`${policy.locale} policy navigation at ${width}px`, area, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });

      await page.goto(`/${policy.locale}/`);

      const footer = page.getByRole('contentinfo');
      const link = footer.getByRole('link', { name: policy.title, exact: true });

      await expect(footer.getByRole('link', { name: policy.settings, exact: true })).toHaveAttribute(
        'href',
        `/${policy.locale}/privacy/`,
      );

      await link.click();

      await expect(page).toHaveURL((url) => url.pathname === `${path}/`);

      await expect(page.getByRole('heading', { name: policy.title, level: 1, exact: true })).toBeVisible();

      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `https://stack.visomi.dev${path}/`);

      await expect(page.locator(`head link[hreflang="${policy.alternativeLocale}"]`)).toHaveAttribute(
        'href',
        `https://stack.visomi.dev/${policy.alternativeLocale}/privacy-policy/`,
      );

      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);

      expect(scrollWidth).toBeLessThanOrEqual(width);

      await page.getByRole('link', { name: policy.alternativeLabel, exact: true }).click();

      await expect(page).toHaveURL((url) => url.pathname === `/${policy.alternativeLocale}/privacy-policy/`);

      await expect(page.getByRole('heading', { name: policy.alternativeTitle, level: 1, exact: true })).toBeVisible();

      await page.goto(`${path}/`);

      const contents = page.getByRole('navigation', { name: policy.toc, exact: true });
      const sectionLink = contents.getByRole('link', { name: policy.section, exact: true });
      const fragment = await sectionLink.getAttribute('href');

      await sectionLink.click();

      await expect(page).toHaveURL((url) => decodeURIComponent(url.hash) === fragment);

      const section = page.getByRole('heading', { name: policy.section, level: 2, exact: true });

      await expect(section).toBeInViewport({ ratio: 1 });

      await expect
        .poll(() =>
          section.evaluate((element) => {
            const header = document.querySelector('[data-site-header]')!;

            return element.getBoundingClientRect().top >= header.getBoundingClientRect().bottom;
          }),
        )
        .toBe(true);
    });
  }
}
