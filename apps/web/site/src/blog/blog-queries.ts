import type { SiteLocale } from '../content/site';

import { findPublishedBlogPost, findPublishedBlogTranslation, listPublishedBlogPosts } from './blog-posts';
import { readBlog } from './blog-database';
import { BLOG_PAGE_SIZE, blogPageNumber, blogPageOffset } from './blog-paths';
import { isBlogSlug } from './blog-slug';

export async function readBlogPage(locals: App.Locals, locale: SiteLocale, segment?: string) {
  const page = blogPageNumber(segment);

  if (page === 0) {
    return { status: 404 } as const;
  }

  const result = await readBlog(locals, (database) =>
    listPublishedBlogPosts(database, locale, { limit: BLOG_PAGE_SIZE + 1, offset: blogPageOffset(page) }),
  );

  if (!result.available) {
    return { status: 503 } as const;
  }

  if (page > 1 && result.value.length === 0) {
    return { status: 404 } as const;
  }

  return {
    status: 200,
    page,
    posts: result.value.slice(0, BLOG_PAGE_SIZE),
    hasNext: result.value.length > BLOG_PAGE_SIZE,
  } as const;
}

export async function readBlogPost(locals: App.Locals, locale: SiteLocale, slug: string | undefined) {
  if (!slug || !isBlogSlug(slug)) {
    return { status: 404 } as const;
  }

  const result = await readBlog(locals, async (database) => {
    const post = await findPublishedBlogPost(database, locale, slug);

    if (!post) {
      return;
    }

    const translation = await findPublishedBlogTranslation(database, locale, post.translationKey);

    return { post, translation };
  });

  if (!result.available) {
    return { status: 503 } as const;
  }

  if (!result.value) {
    return { status: 404 } as const;
  }

  return { status: 200, ...result.value } as const;
}
