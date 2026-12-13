import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

export const blogPosts = pgTable(
  'blog_posts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    translationKey: text('translation_key').notNull(),
    locale: text('locale', { enum: ['en', 'es'] }).notNull(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    bodyHtml: text('body_html').notNull(),
    status: text('status', { enum: ['draft', 'published'] }).notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (post) => [
    unique('blog_posts_locale_slug_key').on(post.locale, post.slug),
    unique('blog_posts_locale_translation_key').on(post.locale, post.translationKey),
    check('blog_posts_locale_check', sql`${post.locale} IN ('en', 'es')`),
    check('blog_posts_slug_check', sql`${post.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check('blog_posts_status_check', sql`${post.status} IN ('draft', 'published')`),
    check('blog_posts_published_at_check', sql`${post.status} <> 'published' OR ${post.publishedAt} IS NOT NULL`),
    index('blog_posts_published_idx')
      .on(post.locale, post.publishedAt.desc().nullsLast(), post.slug)
      .where(sql`${post.status} = 'published'`),
  ],
);
