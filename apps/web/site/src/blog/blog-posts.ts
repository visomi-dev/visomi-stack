import { and, asc, eq, lte, ne, sql } from 'drizzle-orm';
import { blogPosts, type Database } from '@visomi-stack/backend-db';

export type BlogPostInput = typeof blogPosts.$inferInsert;
type BlogLocale = BlogPostInput['locale'];

const publicPost = and(sql`${blogPosts.status} = 'published'`, lte(blogPosts.publishedAt, sql`now()`));
const publishedAt = sql<Date>`${blogPosts.publishedAt}`.mapWith(blogPosts.publishedAt);
const lastModified = sql<Date>`greatest(${blogPosts.publishedAt}, ${blogPosts.updatedAt})`.mapWith(blogPosts.updatedAt);
const publicFields = {
  locale: blogPosts.locale,
  slug: blogPosts.slug,
  title: blogPosts.title,
  summary: blogPosts.summary,
  publishedAt,
};

export function listPublishedBlogPosts(
  database: Database,
  locale: BlogLocale,
  page: { limit: number; offset: number },
) {
  return database
    .select(publicFields)
    .from(blogPosts)
    .where(and(publicPost, eq(blogPosts.locale, locale)))
    .orderBy(sql`${blogPosts.publishedAt} DESC NULLS LAST`, asc(blogPosts.slug))
    .limit(page.limit)
    .offset(page.offset);
}

export async function findPublishedBlogPost(database: Database, locale: BlogLocale, slug: string) {
  const [post] = await database
    .select({ ...publicFields, bodyHtml: blogPosts.bodyHtml, lastModified, translationKey: blogPosts.translationKey })
    .from(blogPosts)
    .where(and(publicPost, eq(blogPosts.locale, locale), eq(blogPosts.slug, slug)));

  return post;
}

export async function findPublishedBlogTranslation(database: Database, locale: BlogLocale, translationKey: string) {
  const [translation] = await database
    .select({ locale: blogPosts.locale, slug: blogPosts.slug })
    .from(blogPosts)
    .where(and(publicPost, ne(blogPosts.locale, locale), eq(blogPosts.translationKey, translationKey)));

  return translation;
}

export function publishedBlogPaths(database: Database) {
  return database
    .select({ locale: blogPosts.locale, slug: blogPosts.slug, lastModified })
    .from(blogPosts)
    .where(publicPost)
    .orderBy(asc(blogPosts.locale), asc(blogPosts.slug));
}

export async function upsertBlogPosts(database: Database, posts: BlogPostInput[]) {
  await database
    .insert(blogPosts)
    .values(posts)
    .onConflictDoUpdate({
      target: [blogPosts.locale, blogPosts.slug],
      set: {
        translationKey: sql`excluded.translation_key`,
        title: sql`excluded.title`,
        summary: sql`excluded.summary`,
        bodyHtml: sql`excluded.body_html`,
        status: sql`excluded.status`,
        publishedAt: sql`excluded.published_at`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`(${blogPosts.translationKey}, ${blogPosts.title}, ${blogPosts.summary}, ${blogPosts.bodyHtml}, ${blogPosts.status}, ${blogPosts.publishedAt})
      IS DISTINCT FROM (excluded.translation_key, excluded.title, excluded.summary, excluded.body_html, excluded.status, excluded.published_at)`,
    });
}
