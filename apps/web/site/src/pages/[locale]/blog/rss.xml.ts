import type { APIRoute } from 'astro';

import { blogFeed } from '../../../blog/blog-feed';
import { isSiteLocale } from '../../../content/site';

export const GET: APIRoute = (context) => {
  const { locale } = context.params;

  return isSiteLocale(locale) ? blogFeed(context, locale) : new Response(null, { status: 404 });
};
