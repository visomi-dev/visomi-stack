import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';
import { z } from 'zod';

import { isBlogSlug } from '../src/blog/blog-slug';

const translation = z
  .strictObject({
    slug: z.string().refine(isBlogSlug),
    title: z.string().trim().min(1),
    summary: z.string().trim().min(1),
    status: z.enum(['draft', 'published']),
    publishedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .refine((post) => post.status === 'draft' || post.publishedAt !== null);

const metadata = z.strictObject({
  translationKey: z.string().refine(isBlogSlug),
  en: translation,
  es: translation,
});

export function parseBlogMetadata(value: unknown) {
  const result = metadata.safeParse(value);

  if (!result.success) {
    throw new Error('blog_metadata_invalid');
  }

  return result.data;
}

const allowedElements = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'code',
  'dd',
  'del',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'time',
  'tr',
  'ul',
  'var',
]);
const commonAttributes = new Set(['class', 'dir', 'id', 'lang', 'title']);
const elementAttributes: Record<string, string[]> = {
  a: ['href'],
  img: ['src', 'alt', 'width', 'height', 'loading'],
  ol: ['start'],
  td: ['colspan', 'rowspan'],
  th: ['colspan', 'rowspan', 'scope'],
  time: ['datetime'],
};

function validateBlogNode(node: DefaultTreeAdapterTypes.ChildNode): void {
  if (!('tagName' in node)) {
    return;
  }

  if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !allowedElements.has(node.tagName)) {
    throw new Error('blog_html_element_invalid');
  }

  for (const { name, value } of node.attrs) {
    if (!commonAttributes.has(name) && !elementAttributes[node.tagName]?.includes(name)) {
      throw new Error('blog_html_attribute_invalid');
    }

    if (name === 'href' || name === 'src') {
      const url = URL.parse(value, 'https://example.invalid');

      if (!url || !['https:', 'http:', ...(name === 'href' ? ['mailto:'] : [])].includes(url.protocol)) {
        throw new Error('blog_html_url_invalid');
      }
    }
  }

  node.childNodes.forEach(validateBlogNode);
}

export function validateBlogHtml(html: string): string {
  const fragment = parseFragment(html);

  if (!fragment.childNodes.length || !html.trim() || /<(?:script|style)\b/i.test(html)) {
    throw new Error('blog_html_invalid');
  }

  fragment.childNodes.forEach(validateBlogNode);

  // Persist the checked fragment so discarded document markup stays out of the rendered page.
  return serialize(fragment);
}
