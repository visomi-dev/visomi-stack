import { sitePath, type SiteLocale } from '../content/site';

import { blogLanguage } from './blog-copy';

export const BLOG_PAGE_SIZE = 10;

export function blogPageNumber(segment: string | undefined): number {
  if (segment === undefined) {
    return 1;
  }

  const page = Number(segment);

  return /^[1-9][0-9]*$/.test(segment) && page > 1 && Number.isSafeInteger(blogPageOffset(page)) ? page : 0;
}

export function blogPageOffset(page: number): number {
  return (page - 1) * BLOG_PAGE_SIZE;
}

export function blogPagePath(locale: SiteLocale, page: number): string {
  const index = sitePath(locale, 'blog');

  return page === 1 ? index : `${index}page/${page}/`;
}

export function blogPostPath(locale: SiteLocale, slug: string): string {
  return `${sitePath(locale, 'blog')}${slug}/`;
}

export function blogFeedPath(locale: SiteLocale): string {
  return `${sitePath(locale, 'blog')}rss.xml`;
}

export function blogDate(locale: SiteLocale, value: Date): string {
  return new Intl.DateTimeFormat(blogLanguage(locale), { dateStyle: 'long', timeZone: 'UTC' }).format(value);
}
