import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { Browser } from '@playwright/test';
import { describe, expect, test, vi } from 'vitest';

import type { Inventory } from '../impact';
import { suites } from '../map';

import { inspect, uniqueFunctions } from './ast';
import { buildMap, generatedArtifact, openRun } from './build-map';
import { compare } from './compare';
import { analyzeFile } from './diff';
import { browserCoverage } from './fixture';
import { authProject, identity, root, schema, specId, type CoverageMap, type Range } from './model';
import { copiedScriptMap } from './prepare-build';
import { astroScriptContent, lineStarts, points, remap } from './remap';

const file = 'apps/web/app/src/app/auth/email/example.ts';
const before = 'export class Example { check() { return false; } }';
const after = 'export class Example { check() { return true; } }';

const range = (startOffset: number, endOffset: number, count: number): Range[] => [{ startOffset, endOffset, count }];

describe('source remapping', () => {
  test('decodes generated UTF-16 offsets and resolves paths relative to the artifact', () => {
    const path = resolve('/synthetic/dist/main.js');
    const map = JSON.stringify({
      version: 3,
      sources: ['../src/feature.ts'],
      sourcesContent: ['export const feature = () => 1;'],
      names: [],
      mappings: 'AAAA;EAAE',
    });

    expect(lineStarts('😀\r\nabc')).toEqual([0, 4]);
    expect(points('😀\r\nabc', map, path)).toMatchObject([
      { offset: 0, file: '/synthetic/src/feature.ts', line: 0, column: 0 },
      { offset: 6, file: '/synthetic/src/feature.ts', line: 0, column: 2 },
    ]);
  });

  test('retains the workspace-relative source path in a localized Angular map', () => {
    const artifact = resolve(root, 'dist/apps/web/app/browser/en/main.js');
    const map = JSON.stringify({ version: 3, sources: [`../${file}`], names: [], mappings: 'AAAA' });

    expect(points('f()', map, artifact)).toMatchObject([{ angularFile: file, line: 0, column: 0 }]);
  });

  test('distinguishes Astro virtual scripts, URL stubs and ordinary source files', () => {
    const artifact = resolve(root, 'dist/apps/web/site/client/_astro/example.js');
    const pointsFor = (source: string, content: string) =>
      points(
        'export {}',
        JSON.stringify({ version: 3, sources: [source], sourcesContent: [content], names: [], mappings: 'AAAA' }),
        artifact,
      );

    expect(pointsFor('theme.astro?astro&type=script&index=0&lang.ts', 'transformed')).toMatchObject([
      { file: resolve(artifact, '../theme.astro'), content: 'transformed', astroScript: 0 },
    ]);
    expect(pointsFor('theme.astro', 'original')).toMatchObject([{ content: 'original', astroScript: undefined }]);
    expect(pointsFor('demo.js?url&no-inline', 'export default import.meta.ROLLDOWN_FILE_URL_123')).toEqual([]);
    expect(pointsFor('demo.js?url&no-inline', 'export default 123')).toMatchObject([{ content: 'export default 123' }]);
  });

  test('verifies the extracted Astro script at its original index', () => {
    const source = "<script>const theme = 'dark'; window.alert(theme);</script>";

    expect(astroScriptContent('theme.astro', source, 0)).toContain('const theme = "dark";');
    expect(astroScriptContent('theme.astro', source.replace('dark', 'light'), 0)).toContain('const theme = "light";');
    expect(astroScriptContent('theme.astro', source, 1)).toBeUndefined();
  });

  test('maps only byte-identical copied scripts, including columns within a line', () => {
    const source = Buffer.from('const s = "😀";\r\n  function run() {}');
    const artifact = resolve('/synthetic/client/example.abc.js');
    const map = copiedScriptMap('../example.js', source, Buffer.from(source));

    expect(map).toBeDefined();
    expect(points(source.toString(), map!, artifact)).toContainEqual({
      offset: source.toString().indexOf('function'),
      file: '/synthetic/example.js',
      angularFile: undefined,
      content: source.toString(),
      line: 1,
      column: 2,
    });
    expect(copiedScriptMap('../example.js', source, Buffer.from('const s = "";'))).toBeUndefined();
  });

  test('recognizes a generated API facade without ignoring application code in the entry', () => {
    const artifact = 'dist/apps/web/api/app.js';
    const facade = [
      'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });',
      'const require_app = require("./chunks/app-abC.js");',
      'exports.createApp = require_app.createApp;',
    ].join('\n');

    expect(generatedArtifact(artifact, facade)).toBe(true);
    expect(generatedArtifact(artifact, `${facade}\nfunction local() {}`)).toBe(false);
    expect(generatedArtifact('dist/apps/web/api/main.js', facade)).toBe(false);
    expect(
      generatedArtifact('dist/apps/web/gateway/app.js', 'export { c as createGatewayApp } from "./chunks/app-abC.js";'),
    ).toBe(true);
  });

  test('ignores uncalled nested ranges and keeps hits from different source functions', () => {
    const original = { file, name: 'Example.check', kind: 'method', span: [10, 30] as [number, number] };
    const other = { file, name: 'Example.other', kind: 'method', span: [30, 50] as [number, number] };
    const mappings = [1, 3, 8, 14, 18].map((offset) => ({
      file,
      angularFile: undefined,
      content: undefined,
      offset,
      line: 0,
      column: offset,
    }));
    const hits = remap(mappings, [range(0, 20, 1), range(2, 12, 0), range(16, 19, 2)], ({ offset }) => {
      if (offset < 2) {
        return undefined;
      }

      if (offset < 12) {
        return { ...original, name: 'notExecuted' };
      }

      return offset < 16 ? original : other;
    });

    expect(hits).toEqual([original, other]);
  });
});

describe('capture inputs', () => {
  test('reports missing, empty and failed inputs before checking the output directory', () => {
    const parent = resolve(root, 'tmp/e2e-impact');

    mkdirSync(parent, { recursive: true });
    const directory = mkdtempSync(join(parent, 'unit-'));
    const input = join(directory, 'input');
    const output = join(directory, 'public', 'map.json.gz');
    const manifest = join(input, 'manifest.json');

    try {
      mkdirSync(join(directory, 'public'), { mode: 0o755 });
      expect(() => buildMap([input], output)).toThrow('capture_missing');
      expect(existsSync(input)).toBe(false);
      mkdirSync(input, { mode: 0o700 });
      expect(() => openRun(input)).toThrow('capture_empty');
      writeFileSync(join(input, 'run'), '', { mode: 0o600 });
      expect(() => openRun(input)).toThrow('capture_missing');
      writeFileSync(manifest, '{', { mode: 0o600 });
      expect(() => openRun(input)).toThrow('invalid_capture_manifest');
      writeFileSync(manifest, JSON.stringify({ passed: false, specs: {}, fingerprints: {} }));
      expect(() => buildMap([input], output)).toThrow('capture_failed');
      writeFileSync(manifest, JSON.stringify({ passed: true, specs: {}, fingerprints: {} }));
      expect(() => openRun(input)).toThrow('capture_empty');
      writeFileSync(manifest, JSON.stringify({ passed: true, specs: { spec: {} }, fingerprints: {} }));
      expect(() => openRun(input)).toThrow('capture_empty');
      writeFileSync(join(input, 'raw-123.json'), '{}', { mode: 0o600 });
      expect(openRun(input).records).toEqual(['raw-123.json']);
      chmodSync(input, 0o755);
      expect(() => openRun(input)).toThrow('coverage_directory_must_be_private');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('browser capture', () => {
  test('skips the profiler in a context with JavaScript explicitly disabled', async () => {
    const browser = new EventEmitter();
    const context = new EventEmitter();
    const startJSCoverage = vi.fn(async () => {
      throw new Error('profiler unavailable');
    });
    const stopJSCoverage = vi.fn(async () => []);
    const page = Object.assign(new EventEmitter(), {
      coverage: { startJSCoverage, stopJSCoverage },
      close: async () => undefined,
    });
    const fakeContext = Object.assign(context, {
      newPage: async () => {
        context.emit('page', page);

        return page;
      },
      pages: () => [page],
      close: async () => undefined,
    });
    const fakeBrowser = Object.assign(browser, {
      newContext: async (_options: { javaScriptEnabled?: boolean }) => {
        browser.emit('context', fakeContext);

        return fakeContext;
      },
    });
    const capture = browserCoverage(fakeBrowser as unknown as Browser);
    const scriptless = await fakeBrowser.newContext({ javaScriptEnabled: false });

    await scriptless.newPage();

    await scriptless.close();

    const scriptlessResult = await capture();

    expect(scriptlessResult).toEqual({ scripts: [], issues: [] });
    expect(startJSCoverage).not.toHaveBeenCalled();
    expect(stopJSCoverage).not.toHaveBeenCalled();

    const captureWithJs = browserCoverage(fakeBrowser as unknown as Browser);
    const enabled = await fakeBrowser.newContext({ javaScriptEnabled: true });

    await enabled.newPage();

    await enabled.close();

    const enabledResult = await captureWithJs();

    expect(enabledResult).toEqual({ scripts: [], issues: ['browser-coverage'] });
    expect(startJSCoverage).toHaveBeenCalledOnce();
    expect(stopJSCoverage).not.toHaveBeenCalled();
  });
});

describe('TypeScript identities', () => {
  test('qualifies nested functions and distinguishes static methods and accessors across source movement', () => {
    const code = `
      @Component({ templateUrl: './example.html' })
      export class Example {
        static save() {}
        get save() { return false; }
        check() { function inner() { return 1; } return inner(); }
      }
      const store = { save: () => 1 };
      [].map(() => 1);
    `;
    const parsed = inspect(file, code);

    expect(parsed.named.map(({ name, kind }) => [name, kind])).toEqual([
      ['Example.save', 'static-method'],
      ['Example.save', 'get'],
      ['Example.check', 'method'],
      ['Example.check.inner', 'function'],
      ['store.save', 'arrow'],
    ]);
    expect(inspect(file, `\n\n${code}`).named.map(identity)).toEqual(parsed.named.map(identity));
    expect(parsed.components).toMatchObject([
      {
        template: 'apps/web/app/src/app/auth/email/example.html',
        owner: { file, name: 'Example', kind: 'component' },
      },
    ]);
  });

  test('excludes ambiguous duplicate definitions', () => {
    expect(uniqueFunctions(inspect(file, 'function one() {} function one() {}').named).size).toBe(0);
  });
});

describe('diff analyzer', () => {
  test('classifies a body edit and preserves both revision spans', () => {
    expect(analyzeFile(file, before, after)).toEqual({
      files: [file],
      fallback: [],
      changes: [
        { file, name: 'Example.check', kind: 'method', kindOfChange: 'body', oldSpan: [23, 48], newSpan: [23, 47] },
      ],
    });
  });

  test('attributes a nested named edit to the nested function', () => {
    const original = 'function outer() { function inner() { return 1; } return inner(); }';

    expect(analyzeFile(file, original, original.replace('1', '2')).changes.map(({ name }) => name)).toEqual([
      'outer.inner',
    ]);
  });

  test.each([
    [file, before, before.replace('check()', 'check(enabled: boolean)'), 'signature-change'],
    [file, before, after.replace('check()', 'read()'), 'added-removed-or-moved-symbol'],
    [file, before, `const enabled = true; ${after}`, 'module-or-unattributed-change'],
    [file, before, after.replace('return true', 'return inject(Flag)'), 'di-route-or-constructor-change'],
    [file, before, 'export class Example { check( {', 'unparseable-code'],
    ['apps/web/app/src/app/app.routes.ts', before, after, 'shared-config-route-or-test-change'],
    ['apps/web/app/src/app/auth/email/example.html', '', 'changed', 'template-owner-unknown'],
    ['apps/web/app/src/app/auth/email/example.css', '', 'changed', 'style-change'],
    ['apps/web/app/src/locales/en.xlf', '', 'changed', 'translation-change'],
    ['libs/backend/db/src/migrations/change.sql', '', 'changed', 'migration-or-data-change'],
  ])('widens %s when pinpointing a function would be unsafe', (path, oldText, newText, reason) => {
    expect(analyzeFile(path, oldText, newText).fallback).toContainEqual({ file: path, reason });
  });
});

describe('shadow comparator', () => {
  const otp = 'apps/web/app-e2e/auth/otp.auth.spec.ts';
  const access = 'apps/web/app-e2e/auth/access.auth.spec.ts';
  const busy = 'apps/web/app-e2e/auth/busy-forms.auth.spec.ts';
  const browsers = [authProject, 'auth-firefox'];
  const inventory: Inventory = {
    suite: suites[2],
    browsers,
    specs: [
      { file: otp, line: 1, tags: ['@otp'], browsers },
      { file: busy, line: 1, tags: ['@otp'], browsers },
      { file: access, line: 1, tags: ['@sign-up'], browsers },
    ],
  };
  const baseSha = 'a'.repeat(40);
  const map: CoverageMap = {
    schema,
    baseSha,
    fingerprints: { config: 'config', runtime: 'runtime', artifacts: 'scripts' },
    functions: [{ file, name: 'Example.check', kind: 'method', span: [23, 48] }],
    shared: [],
    incomplete: {},
    specs: { [specId(authProject, otp)]: [], [specId(authProject, access)]: [0], [specId(authProject, busy)]: [] },
    specTests: { [specId(authProject, otp)]: 1, [specId(authProject, access)]: 1, [specId(authProject, busy)]: 1 },
  };
  const diff = analyzeFile(file, before, after);
  const run = (coverage?: CoverageMap) =>
    compare({
      diff,
      inventories: [inventory],
      base: baseSha,
      head: 'head',
      config: 'config',
      runtime: 'runtime',
      map: coverage,
      durations: {
        [specId(authProject, otp)]: 2000,
        [specId(authProject, busy)]: 500,
        [specId(authProject, access)]: 1500,
      },
    });

  test('reports additional runtime hits and only uses matching duration samples', () => {
    expect(run(map).rows).toMatchObject([
      {
        browser: authProject,
        phase1: [busy, otp],
        functionLevel: [access],
        observed: [access],
        added: [access],
        fallback: [],
        phase1Estimate: { count: 2, estimatedMs: 2500 },
        functionEstimate: { count: 1, estimatedMs: 1500 },
      },
      {
        browser: 'auth-firefox',
        phase1: [busy, otp],
        functionLevel: [busy, otp],
        fallback: ['browser-sensitive-change'],
      },
    ]);
    expect(run(map).rows[1].phase1Estimate).toEqual({ count: 2 });
  });

  test.each([
    [undefined, 'missing-map'],
    [{ ...map, baseSha: 'b'.repeat(40) }, 'stale-map'],
    [{ ...map, shared: [0] }, 'shared-function-hit'],
    [{ ...map, specs: { [specId(authProject, access)]: [0] } }, 'missing-or-partial-chromium-capture'],
    [
      { ...map, incomplete: { [specId(authProject, busy)]: ['browser-coverage'] } },
      'missing-or-partial-chromium-capture',
    ],
    [
      { ...map, specTests: { ...map.specTests, [specId(authProject, access)]: 0 } },
      'missing-or-partial-chromium-capture',
    ],
    [{ ...map, functions: [] }, 'unmapped-changed-function'],
    [{ ...map, specs: { ...map.specs, [specId(authProject, access)]: [] } }, 'empty-function-intersection'],
  ] satisfies [CoverageMap | undefined, string][])(
    'keeps Phase 1 on incomplete or uncertain evidence',
    (coverage, reason) => {
      const row = run(coverage).rows[0];

      expect(row.functionLevel).toEqual(row.phase1);
      expect(row.fallback).toContain(reason);
    },
  );
});
