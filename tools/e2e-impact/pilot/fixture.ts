import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { test as base, type Browser, type BrowserContext, type Page } from '@playwright/test';

import {
  captureDirectory,
  environment,
  repoFile,
  roles,
  safeSpec,
  schema,
  specId,
  writeJson,
  type CaptureIssue,
  type Raw,
  type Role,
  type Script,
} from './model';
import { sanitize } from './raw';

function snapshot(directory: string, role: Role): Promise<Raw> {
  return new Promise((resolve) => {
    const failed: Raw = { schema, spec: null, source: 'server', scripts: [], issues: ['server-coverage'] };
    const path = relative(process.cwd(), join(directory, `${role}.sock`));
    const socket = createConnection(path);
    const chunks: Buffer[] = [];
    let size = 0;
    const deadline = setTimeout(() => socket.destroy(), 12_000);

    socket.on('error', () => socket.destroy());
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;

      if (size > 64 * 1024 * 1024) {
        socket.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    socket.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Raw);
      } catch {
        resolve(failed);
      }
    });
    socket.once('close', () => {
      clearTimeout(deadline);
      resolve(failed);
    });
  });
}

function save(directory: string, raw: Raw): void {
  writeJson(join(directory, `raw-${randomUUID()}.json`), raw);
}

function serverCoverage(directory: string, processes: readonly Role[]) {
  let active: string | null = null;
  let startIssues: CaptureIssue[] = [];
  const take = async () => Promise.all(processes.map((role) => snapshot(directory, role)));

  async function end(): Promise<void> {
    if (!active) {
      return;
    }

    // Let short-lived HTTP and teardown work settle before resetting isolate-wide counters.
    await delay(75);

    const records = await take();

    save(directory, {
      schema,
      spec: active,
      source: 'server',
      scripts: records.flatMap(({ scripts }) => scripts),
      issues: [...new Set([...startIssues, ...records.flatMap(({ issues }) => issues)])],
    });
    active = null;
  }

  return {
    async begin(spec: string): Promise<void> {
      if (active === spec) {
        return;
      }

      await end();

      const records = await take();

      startIssues = [...new Set(records.flatMap(({ issues }) => issues))];
      save(directory, {
        schema,
        spec: null,
        source: 'server',
        scripts: records.flatMap(({ scripts }) => scripts),
        issues: startIssues,
      });
      active = spec;
    },
    end,
  };
}

export function browserCoverage(browser: Browser) {
  const scripts: Script[] = [];
  const issues = new Set<CaptureIssue>();
  const worker = () => issues.add('worker-coverage');
  const popup = () => issues.add('popup-start');
  const pages = new Map<Page, { ready: Promise<void>; stop: () => Promise<void> }>();
  const detach: (() => void)[] = [];
  const scriptless = new WeakSet<BrowserContext>();
  const newContext = browser.newContext.bind(browser);

  browser.newContext = async (options) => {
    const context = await newContext(options);

    if (options?.javaScriptEnabled === false) {
      scriptless.add(context);
    }

    return context;
  };

  function observe(context: BrowserContext): void {
    function start(page: Page): Promise<void> {
      if (scriptless.has(context)) {
        return Promise.resolve();
      }

      // The normal page creation path below awaits the profiler before returning the page to the test.
      const existing = pages.get(page);

      if (existing) {
        return existing.ready;
      }

      const started = page.coverage.startJSCoverage({ resetOnNavigation: false }).catch(() => {
        issues.add('browser-coverage');

        return false;
      });
      let finished: Promise<void> | undefined;
      const stop = () =>
        (finished ??= started.then(async (status) => {
          if (status === false) {
            return;
          }

          try {
            const result = await page.coverage.stopJSCoverage();

            scripts.push(...sanitize(result, true));
          } catch {
            issues.add('browser-coverage');
          }
        }));

      const ready = started.then(() => undefined);

      pages.set(page, { ready, stop });

      const close = page.close.bind(page);

      page.close = async (options) => {
        await stop();

        await close(options);
      };
      let origin: string | undefined;
      const frameNavigated = (frame: ReturnType<Page['mainFrame']>) => {
        if (frame !== page.mainFrame() || !/^https?:/.test(frame.url())) {
          return;
        }

        const next = new URL(frame.url()).origin;

        if (origin && origin !== next) {
          issues.add('renderer-change');
        }

        origin = next;
      };

      page.on('worker', worker);
      page.on('popup', popup);
      page.on('framenavigated', frameNavigated);
      detach.push(() => {
        page.off('worker', worker);
        page.off('popup', popup);
        page.off('framenavigated', frameNavigated);
        page.close = close;
      });

      return ready;
    }

    let opening = 0;
    const pageEvent = (page: Page) => {
      void start(page);

      if (!opening) {
        issues.add('popup-start');
      }
    };
    const newPage = context.newPage.bind(context);
    const close = context.close.bind(context);

    context.newPage = async () => {
      opening++;

      try {
        const page = await newPage();

        await start(page);

        return page;
      } finally {
        opening--;
      }
    };
    context.close = async (options) => {
      await Promise.all(context.pages().map((page) => pages.get(page)?.stop()));

      await close(options);
    };
    context.on('page', pageEvent);
    context.on('serviceworker', worker);
    detach.push(() => {
      context.off('page', pageEvent);
      context.off('serviceworker', worker);
      context.newPage = newPage;
      context.close = close;
    });
  }

  browser.on('context', observe);

  return async () => {
    browser.off('context', observe);
    browser.newContext = newContext;

    await Promise.all([...pages.values()].map(({ stop }) => stop()));

    detach.forEach((remove) => remove());

    return { scripts, issues: [...issues] };
  };
}

type ServerCoverage = ReturnType<typeof serverCoverage> | undefined;

export const test = process.env[environment]
  ? base.extend<{ pilotCoverage: void; pilotSpec: void }, { pilotServer: ServerCoverage }>({
      pilotServer: [
        async ({ browserName }, use, info) => {
          const processes = roles[info.project.name as keyof typeof roles];
          const directory = process.env[environment];

          if (!directory || !processes || browserName !== 'chromium') {
            await use(undefined);

            return;
          }

          if (info.config.workers !== 1) {
            throw new Error('coverage_requires_one_playwright_worker');
          }

          const state = serverCoverage(captureDirectory(directory), processes);

          try {
            await use(state);
          } finally {
            await state.end();
          }
        },
        { scope: 'worker', timeout: 45_000 },
      ],
      pilotSpec: [
        async ({ pilotServer }, use, info) => {
          const file = repoFile(info.file);
          const spec = file && specId(info.project.name, file);

          if (pilotServer && spec && safeSpec(spec)) {
            await pilotServer.begin(spec);
          }

          await use();
        },
        // Playwright 1.64 also resolves this automatic fixture before file hooks.
        { auto: 'all-hooks-included' as unknown as true, timeout: 45_000 },
      ],
      pilotCoverage: [
        async ({ browser, browserName, pilotServer, pilotSpec: _pilotSpec }, use, info) => {
          const directory = process.env[environment];
          const file = repoFile(info.file);
          const spec = file && specId(info.project.name, file);

          if (!directory || browserName !== 'chromium' || !pilotServer || !spec || !safeSpec(spec)) {
            await use();

            return;
          }

          const stop = browserCoverage(browser);

          try {
            await use();
          } finally {
            const capture = await stop();

            save(captureDirectory(directory), { schema, spec, source: 'browser', ...capture });
          }
        },
        { auto: true, timeout: 45_000 },
      ],
    })
  : base;
