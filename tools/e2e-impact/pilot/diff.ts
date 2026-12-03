import { basename, matchesGlob } from 'node:path';

import { runAll } from '../map';

import { inspect, uniqueFunctions, type SourceFunction } from './ast';
import { git, type Identity, type Span } from './model';

export type Change = Identity & { oldSpan: Span; newSpan: Span; kindOfChange: 'body' | 'signature' | 'template' };
export type Fallback = { file: string; reason: string };
export type Diff = { files: string[]; changes: Change[]; fallback: Fallback[] };

export const sourceCode = /\.[cm]?[jt]sx?$/;

function masked(text: string, span: Span, functions: Iterable<SourceFunction>, exclude?: SourceFunction): string {
  let result = '';
  let cursor = span[0];

  for (const fn of functions) {
    const [start, end] = fn.body;

    if (fn === exclude || start < cursor || end > span[1]) {
      continue;
    }

    result += `${text.slice(cursor, start)}\0`;
    cursor = end;
  }

  return result + text.slice(cursor, span[1]);
}

function fileFallback(file: string): string | undefined {
  if (/(?:^|[/.-])(?:i18n|locales?)(?:[/.-]|$)|\.(?:xlf|xliff)$/.test(file)) {
    return 'translation-change';
  }

  if (/(?:^|[/.-])(?:migrations?|seeds?)(?:[/.-]|$)|\.sql$/.test(file)) {
    return 'migration-or-data-change';
  }

  if (/\.(?:css|scss|sass|less)$/.test(file)) {
    return 'style-change';
  }

  if (file.endsWith('.html')) {
    return 'template-owner-unknown';
  }

  if (file.endsWith('.astro')) {
    return 'astro-markup-change';
  }

  if (!sourceCode.test(file)) {
    return 'config-or-non-code-change';
  }

  if (
    runAll.some((glob) => matchesGlob(file, glob)) ||
    /(?:^|[/.-])(?:config|routes?|router|providers?|fixtures|support)(?:[/.-]|$)/i.test(file) ||
    /\.(?:spec|test|d)\.[cm]?[jt]sx?$/.test(file)
  ) {
    return 'shared-config-route-or-test-change';
  }

  return undefined;
}

const signature = (text: string, fn: SourceFunction): string =>
  text.slice(fn.span[0], fn.body[0]) + text.slice(fn.body[1], fn.span[1]);

export function analyzeFile(file: string, oldText: string | undefined, newText: string | undefined): Diff {
  const result: Diff = { files: [file], changes: [], fallback: [] };
  const fallback = (reason: string) => result.fallback.push({ file, reason });

  if (oldText === undefined || newText === undefined) {
    fallback('added-deleted-or-moved-file');

    return result;
  }

  const excluded = fileFallback(file);

  if (excluded) {
    fallback(excluded);

    return result;
  }

  const oldSource = inspect(file, oldText);
  const newSource = inspect(file, newText);

  if (!oldSource.parsed || !newSource.parsed) {
    fallback('unparseable-code');

    return result;
  }

  return analyzeFunctions(result, oldText, newText, oldSource.named, newSource.named);
}

function analyzeFunctions(
  result: Diff,
  oldText: string,
  newText: string,
  previous: SourceFunction[],
  next: SourceFunction[],
): Diff {
  const [file] = result.files;
  const fallback = (reason: string) => result.fallback.push({ file, reason });
  const oldFunctions = uniqueFunctions(previous);
  const newFunctions = uniqueFunctions(next);

  if (
    [...oldFunctions.keys()].some((key) => !newFunctions.has(key)) ||
    [...newFunctions.keys()].some((key) => !oldFunctions.has(key))
  ) {
    fallback('added-removed-or-moved-symbol');
  }

  for (const [key, before] of oldFunctions) {
    const after = newFunctions.get(key);

    if (!after) {
      continue;
    }

    const kindOfChange = signature(oldText, before) === signature(newText, after) ? 'body' : 'signature';

    if (
      kindOfChange === 'body' &&
      masked(oldText, before.body, oldFunctions.values(), before) ===
        masked(newText, after.body, newFunctions.values(), after)
    ) {
      continue;
    }

    const { name, kind } = before;

    result.changes.push({ file, name, kind, oldSpan: before.span, newSpan: after.span, kindOfChange });

    if (kindOfChange === 'signature') {
      fallback('signature-change');
    }

    if (before.unsafe || after.unsafe) {
      fallback('di-route-or-constructor-change');
    }
  }

  if (
    masked(oldText, [0, oldText.length], oldFunctions.values()) !==
    masked(newText, [0, newText.length], newFunctions.values())
  ) {
    fallback('module-or-unattributed-change');
  }

  if (!result.changes.length && !result.fallback.length) {
    fallback('unattributed-change');
  }

  result.fallback = [...new Map(result.fallback.map((entry) => [entry.reason, entry])).values()];

  return result;
}

function templateOwner(sha: string, file: string) {
  const filename = basename(file);
  let candidates: string;

  try {
    candidates = git('grep', '-l', '-z', '-F', '-e', filename, sha, '--', 'apps/web/app/src', 'libs');
  } catch (error) {
    if ((error as { status?: number }).status === 1) {
      return;
    }

    throw error;
  }
  const owners = candidates
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const path = entry.slice(sha.length + 1);

      if (!sourceCode.test(path)) {
        return [];
      }

      return inspect(path, git('show', entry))
        .components.filter(({ template }) => template === file)
        .map(({ owner }) => owner);
    });

  return owners.length === 1 ? owners[0] : undefined;
}

export function analyze(base: string, head: string, overlay?: { file: string; text: string }): Diff {
  const files = git('diff', '--name-only', '--no-renames', '-z', base, head, '--').split('\0').filter(Boolean);

  if (overlay && !files.includes(overlay.file)) {
    files.push(overlay.file);
  }

  const blob = (sha: string, file: string): string | undefined => {
    if (!sourceCode.test(file)) {
      return '';
    }

    // Tree lookup distinguishes absent files from Git errors and avoids treating symlinks as source.
    const entry = git('ls-tree', sha, '--', `:(literal)${file}`);

    return /^100(?:644|755) blob /.test(entry) ? git('show', `${sha}:${file}`) : undefined;
  };
  const results = files.map((file) => {
    const result = analyzeFile(file, blob(base, file), overlay?.file === file ? overlay.text : blob(head, file));

    if (!file.endsWith('.html')) {
      return result;
    }

    const before = templateOwner(base, file);
    const after = templateOwner(head, file);

    if (!before || before.file !== after?.file || before.name !== after.name) {
      return result;
    }

    // Retain Phase 1 for template edits while exposing observed component coverage in the report.
    result.fallback = [{ file, reason: 'component-template-change' }];
    result.changes.push({
      file: before.file,
      name: before.name,
      kind: before.kind,
      oldSpan: before.span,
      newSpan: after.span,
      kindOfChange: 'template',
    });

    return result;
  });

  return {
    files,
    changes: results.flatMap(({ changes }) => changes),
    fallback: results.flatMap(({ fallback }) => fallback),
  };
}
