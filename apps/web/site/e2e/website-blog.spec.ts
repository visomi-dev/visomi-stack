import { expect, test as base } from '@playwright/test';

import { test } from './support/blog';
import { selectTheme } from './support/theme';

const area = { tag: '@blog' };
const translations = [
  {
    locale: 'en',
    language: 'en',
    slug: 'introducing-visomi-stack',
    title: 'Introducing Visomi Stack, a reusable application foundation',
    bodyHeading: 'The work that repeats with every product',
    translation: 'Read in Spanish',
    date: 'December 9, 2026',
    skip: 'Skip to content',
  },
  {
    locale: 'es',
    language: 'es-MX',
    slug: 'presentacion-de-visomi-stack',
    title: 'Visomi Stack, una base reutilizable para aplicaciones',
    bodyHeading: 'Antes de que alguien pueda probar el producto',
    translation: 'Leer en inglés',
    date: '9 de diciembre de 2026',
    skip: 'Saltar al contenido',
  },
] as const;

for (const [index, copy] of translations.entries()) {
  const { locale, language, slug, title, bodyHeading, translation, date } = copy;
  const alternate = translations[1 - index];
  const blogPath = `/${locale}/blog/`;
  const alternatePath = `/${alternate.locale}/blog/${alternate.slug}/`;

  for (const theme of ['light', 'dark']) {
    test(`reads the ${language} introduction in ${theme} mode`, area, async ({ page }) => {
      await page.setViewportSize(theme === 'light' ? { width: 1440, height: 900 } : { width: 390, height: 844 });

      await page.goto(`/${locale}/`);

      await selectTheme(page, theme);

      await page.getByRole('main').getByRole('link', { name: 'Blog', exact: true }).click();

      await expect(page).toHaveURL(blogPath);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Blog');

      await expect(page.getByRole('main').getByRole('heading', { level: 2 }).first()).toHaveText(title);

      await page.getByRole('link', { name: title, exact: true }).click();

      await expect(page).toHaveURL(`${blogPath}${slug}/`);

      await expect(page.locator('html')).toHaveAttribute('lang', language);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);

      await expect(page.getByRole('heading', { name: bodyHeading })).toBeVisible();

      await expect(page.locator('article time')).toHaveText(date);

      await expect(page.locator('[data-theme-switcher]')).toHaveAttribute('aria-pressed', String(theme === 'dark'));

      const contentWidth = await page.evaluate(() => document.documentElement.scrollWidth);

      expect(contentWidth).toBeLessThanOrEqual(page.viewportSize()!.width);

      await expect(page.locator(`head link[rel="alternate"][hreflang="${alternate.language}"]`)).toHaveAttribute(
        'href',
        `https://stack.visomi.dev${alternatePath}`,
      );

      await expect(page.locator('head meta[property="og:type"]')).toHaveAttribute('content', 'article');

      await page.keyboard.press('Tab');

      await expect(page.getByRole('link', { name: copy.skip })).toBeFocused();

      await page.keyboard.press('Enter');

      await expect(page.getByRole('main')).toBeFocused();

      await page.getByRole('link', { name: translation, exact: true }).click();

      await expect(page).toHaveURL(alternatePath);

      await expect(page.getByRole('heading', { level: 1 })).toHaveText(alternate.title);
    });
  }
}

test(
  'paginates both editions and hides drafts, scheduled posts, and invalid pages',
  area,
  async ({ page, request }) => {
    for (const { locale } of translations) {
      const path = `/${locale}/blog/`;

      await page.goto(path);

      await expect(page.locator('main article')).toHaveCount(10);

      await expect(page.locator('main article').nth(1)).toContainText('Synthetic article 10');

      await page.locator('main nav a[rel="next"]').click();

      await expect(page).toHaveURL(`${path}page/2/`);

      await expect(page.locator('main article')).toHaveCount(1);

      await expect(page.locator('main article').first()).toContainText('Synthetic article 1');

      await expect(page.locator('main nav [aria-current="page"]')).toBeVisible();

      await page.locator('main nav a[rel="prev"]').click();

      await expect(page).toHaveURL(path);

      for (const suffix of ['example-11/', 'example-12/', 'page/1/', 'page/03/', 'page/3/']) {
        const response = await request.get(path + suffix);

        expect(response.status()).toBe(404);
      }
    }
  },
);

test('serves localized feeds, sitemap lastmod, and nonced article metadata', area, async ({ page, request }) => {
  const response = await request.get('/sitemap.xml');

  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/xml');
  const sitemap = await response.text();

  expect(sitemap).not.toMatch(/example-(11|12)\/|\/blog\/page\//);

  for (const { locale, language, slug, title } of translations) {
    const path = `/${locale}/blog/${slug}/`;
    const canonical = `https://stack.visomi.dev${path}`;
    const feedPath = `/${locale}/blog/rss.xml`;
    const feed = await request.get(feedPath);
    const xml = await feed.text();

    expect(feed.status()).toBe(200);
    expect(feed.headers()['content-type']).toContain('application/rss+xml');
    expect(xml).not.toMatch(/example-(11|12)\//);
    const documents = await page.evaluate(
      ({ sitemapSource, rssSource, postUrl }) => {
        const parser = new DOMParser();
        const sitemapDocument = parser.parseFromString(sitemapSource, 'application/xml');
        const rssDocument = parser.parseFromString(rssSource, 'application/xml');
        const entry = [...sitemapDocument.querySelectorAll('url')].find(
          (node) => node.querySelector('loc')?.textContent === postUrl,
        );

        return {
          errors:
            sitemapDocument.querySelectorAll('parsererror').length + rssDocument.querySelectorAll('parsererror').length,
          modified: entry?.querySelector('lastmod')?.textContent,
          firstItem: rssDocument.querySelector('item > title')?.textContent,
          language: rssDocument.querySelector('channel > language')?.textContent,
        };
      },
      { sitemapSource: sitemap, rssSource: xml, postUrl: canonical },
    );

    expect(documents).toEqual({ errors: 0, modified: expect.any(String), firstItem: title, language });
    expect(Date.parse(documents.modified!)).toBeGreaterThanOrEqual(Date.parse('2026-12-09T06:00:00.000Z'));
    const post = await page.goto(path);
    const csp = post?.headers()['content-security-policy'];
    const nonce = /script-src\s[^;]*'nonce-([^']+)'/.exec(csp ?? '')?.[1];

    expect(nonce).toBeTruthy();

    await expect(page.locator('head link[rel="canonical"]')).toHaveAttribute('href', canonical);

    await expect(page.locator('head link[type="application/rss+xml"]')).toHaveAttribute(
      'href',
      `https://stack.visomi.dev${feedPath}`,
    );

    await expect(page.locator('head meta[property="article:published_time"]')).toHaveAttribute(
      'content',
      '2026-12-09T06:00:00.000Z',
    );

    await expect(page.locator('head meta[property="article:modified_time"]')).toHaveAttribute(
      'content',
      documents.modified!,
    );

    const data = await page
      .locator('head script[type="application/ld+json"]')
      .evaluate((script: HTMLScriptElement) => ({
        nonce: script.nonce,
        schema: JSON.parse(script.textContent),
      }));

    expect(data).toEqual({
      nonce,
      schema: expect.objectContaining({
        '@type': 'BlogPosting',
        headline: title,
        url: canonical,
        inLanguage: language,
        dateModified: documents.modified,
      }),
    });
  }
});

test('renders the localized empty index with a successful status', area, ({ blog }) => {
  expect(blog.emptyStatus).toBe(200);
  expect(blog.empty).toContain('Todavía no hay artículos publicados.');
});

base('serves a localized 503 when the gateway has no database', area, async ({ page, request }) => {
  const response = await page.goto('/es/blog/');

  expect(response?.status()).toBe(503);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('El blog no está disponible en este momento.');

  const feed = await request.get('/en/blog/rss.xml');
  const sitemap = await request.get('/sitemap.xml');

  expect(feed.status()).toBe(503);
  expect(sitemap.status()).toBe(200);
});
