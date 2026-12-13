import { getTableConfig } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

import { blogPosts } from './schema-blog';

it('enforces per-locale identity, publishable rows and a published listing index', () => {
  const table = getTableConfig(blogPosts);

  expect(table.uniqueConstraints.map((constraint) => constraint.name)).toEqual([
    'blog_posts_locale_slug_key',
    'blog_posts_locale_translation_key',
  ]);
  expect(table.checks.map((constraint) => constraint.name)).toEqual([
    'blog_posts_locale_check',
    'blog_posts_slug_check',
    'blog_posts_status_check',
    'blog_posts_published_at_check',
  ]);
  expect(table.indexes.map((index) => index.config.name)).toEqual(['blog_posts_published_idx']);
});
