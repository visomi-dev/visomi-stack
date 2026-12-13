import type { APIContext } from 'astro';

import { sitePath, type SiteLocale } from '../content/site';

import { blogCopy, blogLanguage } from './blog-copy';
import { listPublishedBlogPosts } from './blog-posts';
import { readBlog } from './blog-database';
import { blogFeedPath, blogPostPath } from './blog-paths';
import { buildRss } from './xml';

const RSS_POST_LIMIT = 50;

export async function blogFeed(context: APIContext, locale: SiteLocale): Promise<Response> {
  const result = await readBlog(context.locals, (database) =>
    listPublishedBlogPosts(database, locale, { limit: RSS_POST_LIMIT, offset: 0 }),
  );

  if (!result.available) {
    return new Response('Service unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  const copy = blogCopy[locale];
  const absolute = (path: string) => new URL(path, context.site ?? context.url).href;
  const xml = buildRss({
    title: `${copy.title} · Visomi Stack`,
    description: copy.description,
    url: absolute(sitePath(locale, 'blog')),
    self: absolute(blogFeedPath(locale)),
    language: blogLanguage(locale),
    posts: result.value.map((post) => ({ ...post, url: absolute(blogPostPath(locale, post.slug)) })),
  });

  return new Response(xml, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}
