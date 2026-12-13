import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDatabase } from '@visomi-stack/backend-db';

import { upsertBlogPosts, type BlogPostInput } from '../src/blog/blog-posts';

import { parseBlogMetadata, validateBlogHtml } from './blog-content';

async function readPosts(directory: string) {
  const posts: BlogPostInput[] = [];
  const slugs = new Set<string>();

  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const folder = join(directory, entry.name);
    const metadataJson = await readFile(join(folder, 'metadata.json'), 'utf8');
    const metadata = parseBlogMetadata(JSON.parse(metadataJson) as unknown);

    if (metadata.translationKey !== entry.name) {
      throw new Error('blog_translation_key_mismatch');
    }

    for (const locale of ['en', 'es'] as const) {
      const post = metadata[locale];
      const key = `${locale}/${post.slug}`;

      if (slugs.has(key)) {
        throw new Error('blog_slug_duplicate');
      }

      const bodyHtml = await readFile(join(folder, `${locale}.html`), 'utf8');

      slugs.add(key);
      posts.push({
        ...post,
        locale,
        translationKey: metadata.translationKey,
        bodyHtml: validateBlogHtml(bodyHtml),
        publishedAt: post.publishedAt ? new Date(post.publishedAt) : null,
      });
    }
  }

  return posts;
}

async function main() {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error('blog_database_url_required');
  }

  const posts = await readPosts(fileURLToPath(new URL('../../../../content/blog/', import.meta.url)));

  if (posts.length > 0) {
    const database = createDatabase(connectionString);

    try {
      await upsertBlogPosts(database.db, posts);
    } catch {
      throw new Error('blog_database_write_failed');
    } finally {
      await database.close();
    }
  }

  console.log(`Synced ${posts.length} blog translations.`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error && /^blog_[a-z_]+$/.test(error.message) ? error.message : 'blog_sync_failed');
  process.exitCode = 1;
}
