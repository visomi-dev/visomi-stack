import type { APIRoute } from 'astro';

import { readBlog } from '../blog/blog-database';
import { blogPostPath } from '../blog/blog-paths';
import { publishedBlogPaths } from '../blog/blog-posts';
import { buildSitemap } from '../blog/xml';
import { sitePath, type SitePage } from '../content/site';

const pages: SitePage[] = ['home', 'architecture', 'docs', 'ui', 'foundations', 'blog'];

export const GET: APIRoute = async ({ locals, site, url }) => {
  const posts = await readBlog(locals, publishedBlogPaths);
  const absolute = (path: string) => new URL(path, site ?? url).href;
  const publicPages = (['en', 'es'] as const).flatMap((locale) =>
    [...pages.map((page) => sitePath(locale, page)), `/${locale}/privacy/`].map((path) => ({ url: absolute(path) })),
  );
  const publicPosts = posts.available
    ? posts.value.map(({ locale, slug, lastModified }) => ({ url: absolute(blogPostPath(locale, slug)), lastModified }))
    : [];

  return new Response(buildSitemap([...publicPages, ...publicPosts]), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      ...(!posts.available && { 'Cache-Control': 'no-store' }),
    },
  });
};
