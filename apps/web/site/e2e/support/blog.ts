import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { workspaceRoot } from '@nx/devkit';
import { test as base } from '@playwright/test';
import { blogPosts, createDatabase } from '@visomi-stack/backend-db';
import { startHttpChild } from '@visomi-stack/dev-testing';
import { testPostgres } from '@visomi-stack/dev-testing/postgres';

const execute = promisify(execFile);

async function seedPagination(url: string) {
  const { db, close } = createDatabase(url);
  const entries = (['en', 'es'] as const).flatMap((locale) =>
    Array.from({ length: 12 }, (_, offset): typeof blogPosts.$inferInsert => {
      const number = offset + 1;
      const slug = `example-${number}`;

      return {
        locale,
        slug,
        translationKey: slug,
        title: `Synthetic article ${number}`,
        summary: 'Synthetic summary.',
        bodyHtml: '<p>Synthetic article body.</p>',
        status: number === 11 ? 'draft' : 'published',
        publishedAt: number === 12 ? new Date('9999-01-01T00:00:00Z') : new Date(Date.UTC(2024, 0, number)),
      };
    }),
  );

  try {
    await db.insert(blogPosts).values(entries);
  } finally {
    await close();
  }
}

type BlogFixture = { origin: string; empty: string; emptyStatus: number };

export const test = base.extend<Record<never, never>, { blog: BlogFixture }>({
  blog: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructured fixture argument.
    async ({}, use) => {
      const fixture = await testPostgres();
      let gateway: Awaited<ReturnType<typeof startHttpChild>> | undefined;

      try {
        const running = await startHttpChild(['dist/apps/web/gateway/main.js'], {
          cwd: workspaceRoot,
          env: {
            NODE_ENV: 'test',
            DATABASE_URL: fixture.url,
            AUTH_ORIGIN: 'http://127.0.0.1',
            AUTH_RP_ID: '127.0.0.1',
            SESSION_SECRET: 'synthetic-e2e-blog-session-secret-32-bytes',
          },
        });

        gateway = running;
        const empty = await fetch(`${gateway.origin}/es/blog/`);
        const html = await empty.text();

        await execute(process.execPath, ['--import', 'tsx', 'apps/web/site/tools/blog-sync.mts'], {
          cwd: workspaceRoot,
          env: { ...process.env, DATABASE_URL: fixture.url, TSX_TSCONFIG_PATH: 'tsconfig.base.json' },
        });

        await seedPagination(fixture.url);

        await use({ origin: gateway.origin, empty: html, emptyStatus: empty.status });
      } finally {
        try {
          if (gateway) {
            gateway.child.kill('SIGTERM');

            await gateway.closed;
          }
        } finally {
          await fixture.stop();
        }
      }
    },
    { scope: 'worker', timeout: 120_000 },
  ],
  baseURL: async ({ blog }, use) => {
    await use(blog.origin);
  },
});
