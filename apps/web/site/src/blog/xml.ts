type FeedItem = { url: string; title: string; summary: string; publishedAt: Date };

function escapeXml(value: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

  return Array.from(value, (character) => {
    const code = character.codePointAt(0)!;
    const allowed =
      code === 0x9 ||
      code === 0xa ||
      code === 0xd ||
      (code >= 0x20 && code <= 0xd7ff) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      code >= 0x10000;

    return allowed ? (entities[character] ?? character) : '';
  }).join('');
}

const declaration = '<?xml version="1.0" encoding="UTF-8"?>';

export function buildRss(feed: {
  title: string;
  description: string;
  url: string;
  self: string;
  language: string;
  posts: FeedItem[];
}): string {
  const items = feed.posts
    .map(
      ({ title, url, summary, publishedAt }) => `
    <item>
      <title>${escapeXml(title)}</title>
      <link>${escapeXml(url)}</link>
      <guid>${escapeXml(url)}</guid>
      <description>${escapeXml(summary)}</description>
      <pubDate>${publishedAt.toUTCString()}</pubDate>
    </item>`,
    )
    .join('');

  return `${declaration}
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(feed.title)}</title>
    <link>${escapeXml(feed.url)}</link>
    <atom:link href="${escapeXml(feed.self)}" rel="self" type="application/rss+xml" />
    <description>${escapeXml(feed.description)}</description>
    <language>${escapeXml(feed.language)}</language>${items}
  </channel>
</rss>`;
}

export function buildSitemap(urls: { url: string; lastModified?: Date }[]): string {
  return `${declaration}
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(({ url, lastModified }) => {
    const lastmod = lastModified ? `<lastmod>${lastModified.toISOString()}</lastmod>` : '';

    return `  <url><loc>${escapeXml(url)}</loc>${lastmod}</url>`;
  })
  .join('\n')}
</urlset>`;
}
