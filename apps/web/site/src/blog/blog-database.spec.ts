import { expect, it, vi } from 'vitest';

import { readBlog } from './blog-database';
import { readBlogPage, readBlogPost } from './blog-queries';

it('returns unavailable when the gateway has no database', async () => {
  const query = vi.fn();

  await expect(readBlog({}, query)).resolves.toEqual({ available: false });

  await expect(readBlogPage({}, 'en')).resolves.toEqual({ status: 503 });

  await expect(readBlogPost({}, 'es', 'example')).resolves.toEqual({ status: 503 });

  expect(query).not.toHaveBeenCalled();
});

it('returns unavailable when the database query fails', async () => {
  const database = {} as NonNullable<App.Locals['database']>;

  await expect(readBlog({ database }, () => Promise.reject(new Error('Synthetic database error')))).resolves.toEqual({
    available: false,
  });
});
