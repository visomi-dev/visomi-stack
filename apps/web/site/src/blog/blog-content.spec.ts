import { expect, it } from 'vitest';

import { parseBlogMetadata, validateBlogHtml } from '../../tools/blog-content';

it('keeps ordinary markup, links and encoded examples', () => {
  const body = '<h2>Example</h2><p><a href="/projects/">See &lt;script&gt;</a></p>';

  expect(validateBlogHtml(body)).toBe(body);
});

it.each([
  '<SCRIPT src="/example.js"></SCRIPT>',
  '<style>p{color:red}</style>',
  '<p StYlE="color:red">Example</p>',
  '<img src="/image.png" onload="example()">',
  '<svg><script>example()</script></svg>',
  '<template><p>Example</p></template>',
  '<a href="java&#115;cript:example()">Example</a>',
  '<iframe srcdoc="Example"></iframe>',
])('rejects HTML with executable, styling or embedded content', (body) => {
  expect(() => validateBlogHtml(body)).toThrow(/^blog_html_/);
});

it('requires an ISO publication date for published posts and permits null for drafts', () => {
  const draft = { slug: 'example', title: 'Example', summary: 'Example', status: 'draft', publishedAt: null };
  const data = { translationKey: 'example', en: draft, es: draft };

  expect(parseBlogMetadata(data)).toEqual(data);
  expect(() => parseBlogMetadata({ ...data, es: { ...draft, status: 'published' } })).toThrow('blog_metadata_invalid');
  expect(() => parseBlogMetadata({ ...data, es: { ...draft, publishedAt: '2026-02-30T00:00:00Z' } })).toThrow(
    'blog_metadata_invalid',
  );
});
