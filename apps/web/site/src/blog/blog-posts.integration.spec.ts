// @vitest-environment node

// @vitest-environment node

import { eq } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { testPostgres } from '@visomi-stack/dev-testing/postgres';
import { blogPosts, createDatabase } from '@visomi-stack/backend-db';

import {
  findPublishedBlogPost,
  findPublishedBlogTranslation,
  listPublishedBlogPosts,
  publishedBlogPaths,
  upsertBlogPosts,
  type BlogPostInput,
} from './blog-posts';

it('filters, orders, paginates and upserts posts in isolated PostgreSQL', async ({ signal }) => {
  const fixture = await testPostgres(undefined, 'web-api', signal);
  const { db, close } = createDatabase(fixture.url);

  const entry = {
    locale: 'en',
    title: 'Synthetic original',
    summary: 'Synthetic summary',
    bodyHtml: '<p>Synthetic body.</p>',
    status: 'published',
    publishedAt: new Date('2024-01-01T00:00:00Z'),
    updatedAt: new Date('2024-01-01T00:00:00Z'),
  } as const;
  const entries: BlogPostInput[] = [
    { ...entry, slug: 'second', translationKey: 'second' },
    { ...entry, slug: 'first', translationKey: 'first' },
    { ...entry, slug: 'newest', translationKey: 'newest', publishedAt: new Date('2024-02-01T00:00:00Z') },
    { ...entry, slug: 'draft', translationKey: 'draft', status: 'draft', publishedAt: null },
    { ...entry, slug: 'future', translationKey: 'future', publishedAt: new Date('9999-01-01T00:00:00Z') },
    { ...entry, slug: 'primero', translationKey: 'first', locale: 'es' },
    { ...entry, slug: 'borrador', translationKey: 'second', locale: 'es', status: 'draft' },
    { ...entry, slug: 'futuro', translationKey: 'newest', locale: 'es', publishedAt: new Date('9999-01-01T00:00:00Z') },
  ];

  try {
    const empty = await listPublishedBlogPosts(db, 'en', { limit: 10, offset: 0 });

    expect(empty).toEqual([]);

    await upsertBlogPosts(db, entries);

    const storedFirst = () => db.select().from(blogPosts).where(eq(blogPosts.slug, 'first'));
    const original = await storedFirst();

    await upsertBlogPosts(db, entries);

    const unchanged = await storedFirst();

    expect(unchanged).toEqual(original);

    await upsertBlogPosts(db, [{ ...entry, slug: 'first', translationKey: 'first', title: 'Updated synthetic title' }]);

    const updated = await storedFirst();

    expect(updated[0].updatedAt.getTime()).toBeGreaterThan(original[0].updatedAt.getTime());

    expect(updated).toEqual([expect.objectContaining({ id: original[0].id, title: 'Updated synthetic title' })]);

    const list = (limit: number, offset: number) => listPublishedBlogPosts(db, 'en', { limit, offset });

    const pageOne = await list(2, 0);
    const pageTwo = await list(2, 2);
    const outside = await list(2, 4);
    const spanish = await listPublishedBlogPosts(db, 'es', { limit: 2, offset: 0 });

    expect(pageOne.map((post) => post.slug)).toEqual(['newest', 'first']);
    expect(pageTwo.map((post) => post.slug)).toEqual(['second']);
    expect(outside).toEqual([]);
    expect(spanish).toEqual([expect.objectContaining({ slug: 'primero', publishedAt: entry.publishedAt })]);
    const first = await findPublishedBlogPost(db, 'en', 'first');

    expect(first).toMatchObject({
      bodyHtml: entry.bodyHtml,
      slug: 'first',
      publishedAt: entry.publishedAt,
    });
    const draft = await findPublishedBlogPost(db, 'en', 'draft');
    const scheduled = await findPublishedBlogPost(db, 'en', 'future');
    const translation = await findPublishedBlogTranslation(db, 'en', 'first');
    const draftTranslation = await findPublishedBlogTranslation(db, 'en', 'second');
    const futureTranslation = await findPublishedBlogTranslation(db, 'en', 'newest');
    const publishedPaths = await publishedBlogPaths(db);

    expect(draft).toBeUndefined();
    expect(scheduled).toBeUndefined();
    expect(translation).toEqual({ locale: 'es', slug: 'primero' });
    expect(draftTranslation).toBeUndefined();
    expect(futureTranslation).toBeUndefined();
    expect(publishedPaths).toEqual([
      { locale: 'en', slug: 'first', lastModified: expect.any(Date) },
      { locale: 'en', slug: 'newest', lastModified: expect.any(Date) },
      { locale: 'en', slug: 'second', lastModified: expect.any(Date) },
      { locale: 'es', slug: 'primero', lastModified: expect.any(Date) },
    ]);
  } finally {
    await close().finally(() => fixture.stop());
  }
}, 100000);
