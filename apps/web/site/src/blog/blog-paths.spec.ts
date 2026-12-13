import { expect, it } from 'vitest';

import { BLOG_PAGE_SIZE, blogPageNumber, blogPageOffset, blogPagePath } from './blog-paths';
import { isBlogSlug } from './blog-slug';

it('uses the locale index for page one and calculates the offset for subsequent pages', () => {
  expect(blogPageNumber(undefined)).toBe(1);
  expect(blogPageNumber('2')).toBe(2);
  expect(blogPageOffset(1)).toBe(0);
  expect(blogPageOffset(3)).toBe(2 * BLOG_PAGE_SIZE);
  expect(blogPagePath('en', 1)).toBe('/en/blog/');
  expect(blogPagePath('es', 2)).toBe('/es/blog/page/2/');
});

it.each(['', '0', '1', '-2', '02', '2.0', '2e1', '2/', '9007199254740992'])('rejects page segment %s', (segment) => {
  expect(blogPageNumber(segment)).toBe(0);
});

it.each(['', 'Uppercase', 'two_words', '-start', 'end-', 'two--hyphens', 'dot.xml', 'a/b', 'és'])(
  'rejects slug %s',
  (slug) => {
    expect(isBlogSlug(slug)).toBe(false);
  },
);

it('accepts lowercase kebab-case with digits', () => {
  expect(isBlogSlug('introducing-visomi-stack-2')).toBe(true);
});
