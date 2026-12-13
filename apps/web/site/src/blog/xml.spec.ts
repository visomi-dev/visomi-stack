import { expect, it } from 'vitest';

import { buildRss, buildSitemap } from './xml';

const url = 'https://example.invalid/blog/?a=1&b=2';
const xmlParser = new DOMParser();

it('produces RSS with escaped element text and attributes', () => {
  const title = 'A & B < "C"';
  const summary = "It's fine";
  const date = new Date('2024-01-01T00:00:00Z');
  const xml = buildRss({
    title,
    description: 'Test feed',
    url,
    self: url,
    language: 'es',
    posts: [{ title, summary, url, publishedAt: date }],
  });
  const document = xmlParser.parseFromString(xml, 'application/xml');

  expect(document.querySelector('parsererror')).toBeNull();
  expect(document.querySelector('item title')?.textContent).toBe(title);
  expect(document.querySelector('item description')?.textContent).toBe(summary);
  expect(document.querySelector('item pubDate')?.textContent).toBe(date.toUTCString());
  expect(document.querySelector('link[rel="self"]')?.getAttribute('href')).toBe(url);
});

it('produces a sitemap with escaped canonical URLs and removes characters disallowed in XML', () => {
  const lastModified = new Date('2024-02-01T00:00:00Z');
  const xml = buildSitemap([{ url: url + String.fromCodePoint(1), lastModified }]);
  const document = xmlParser.parseFromString(xml, 'application/xml');

  expect(document.querySelector('parsererror')).toBeNull();
  expect(document.querySelector('loc')?.textContent).toBe(url);
  expect(document.querySelector('lastmod')?.textContent).toBe(lastModified.toISOString());
});
