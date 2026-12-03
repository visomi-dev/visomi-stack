import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { select, type Inventory } from '../impact';

import { authProject, identity, schema, specId, type CoverageMap } from './model';
import type { Diff } from './diff';

type Durations = Readonly<Record<string, number>>;
export type Estimate = { count: number; estimatedMs?: number };
type Row = {
  project: string;
  browser: string;
  phase1: string[];
  functionLevel: string[];
  observed: string[];
  added: string[];
  fallback: string[];
  phase1Estimate: Estimate;
  functionEstimate: Estimate;
};

export function readMap(file: string): CoverageMap {
  const map = JSON.parse(
    gunzipSync(readFileSync(file), { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8'),
  ) as CoverageMap;

  if (
    map.schema !== schema ||
    !/^[\da-f]{40,64}$/.test(map.baseSha) ||
    !Array.isArray(map.functions) ||
    !Array.isArray(map.shared) ||
    !map.specs ||
    !map.incomplete ||
    !map.specTests ||
    !map.fingerprints
  ) {
    throw new Error('invalid_coverage_map');
  }

  return map;
}

function estimate(browser: string, files: string[], durations?: Durations): Estimate {
  if (!durations) {
    return { count: files.length };
  }

  const times = files.map((file) => durations[specId(browser, file)]);

  return times.every((time) => Number.isFinite(time) && time >= 0)
    ? { count: files.length, estimatedMs: times.reduce((a, b) => a + b, 0) }
    : { count: files.length };
}

type Options = {
  diff: Diff;
  inventories: Inventory[];
  base: string;
  head: string;
  config: string;
  runtime: string;
  map?: CoverageMap;
  durations?: Durations;
  extraFallback?: string[];
};

function evidence({ diff, base, config, runtime, map, extraFallback = [] }: Options) {
  const fallback = new Set([...extraFallback, ...diff.fallback.map(({ reason }) => reason)]);
  const changed = new Set(diff.changes.map(identity));
  const indices = new Set<number>();
  const known = new Set<string>();

  if (!diff.files.length) {
    return { fallback, changed, indices };
  }

  if (!map) {
    fallback.add('missing-map');

    return { fallback, changed, indices };
  }

  if (map.baseSha !== base) {
    fallback.add('stale-map');
  }

  if (map.fingerprints.config !== config) {
    fallback.add('incompatible-config');
  }

  if (map.fingerprints.runtime !== runtime) {
    fallback.add('incompatible-runtime');
  }

  if (map.incomplete['shared']?.length) {
    fallback.add('incomplete-shared-capture');
  }

  map.functions.forEach((fn, index) => {
    const id = identity(fn);

    if (!changed.has(id)) {
      return;
    }

    indices.add(index);
    known.add(id);
  });

  if (known.size !== changed.size) {
    fallback.add('unmapped-changed-function');
  }

  if (map.shared.some((index) => indices.has(index))) {
    fallback.add('shared-function-hit');
  }

  return { fallback, changed, indices };
}

function incompleteCapture(map: CoverageMap, file: string, expected: number | undefined): boolean {
  const id = specId(authProject, file);

  return (
    !map.specs[id] || Boolean(map.incomplete[id]?.length) || expected === undefined || map.specTests[id] !== expected
  );
}

function compareInventory(
  options: Options,
  inv: Inventory,
  { fallback, changed, indices }: ReturnType<typeof evidence>,
): Row[] {
  const { diff, map, durations } = options;
  const auth = inv.suite.auth;
  const jobs = select(diff.files, [inv]);
  const counts = new Map<string, number>();

  for (const test of inv.specs) {
    if (test.browsers.includes(authProject)) {
      counts.set(test.file, (counts.get(test.file) ?? 0) + 1);
    }
  }
  const browserSensitive = diff.files.some(
    (file) =>
      !/^(?:apps\/web\/(?:api|gateway)\/src\/|libs\/(?:backend|web\/backend)\/)/.test(file) ||
      /(?:passkeys?|webauthn|browser)/i.test(file),
  );
  const suiteFallback = new Set(fallback);

  if (diff.files.length && !auth) {
    suiteFallback.add('outside-auth-pilot');
  }

  return inv.browsers.map((browser) => {
    const specFiles = inv.specs.filter((test) => test.browsers.includes(browser)).map(({ file }) => file);
    const files = [...new Set(specFiles)].sort();
    const selection = jobs.find((job) => job.browser === (auth ? browser : ''))?.specs;
    const phase1 = files.filter(
      (file) => selection === 'all' || (Array.isArray(selection) && selection.includes(file)),
    );
    const observedIndices = new Set<number>();
    const observed = files.filter((file) => {
      const hits = map?.specs[specId(auth ? authProject : browser, file)]?.filter((index) => indices.has(index)) ?? [];

      hits.forEach((index) => observedIndices.add(index));

      return hits.length > 0;
    });

    const reasons = new Set(suiteFallback);

    if (selection === 'all') {
      reasons.add('phase1-full-suite');
    }

    if (auth && map) {
      if (files.some((file) => incompleteCapture(map, file, counts.get(file)))) {
        reasons.add('missing-or-partial-chromium-capture');
      }

      if (observedIndices.size > 0 && observedIndices.size < indices.size) {
        reasons.add('unobserved-changed-function');
      }

      if (browser !== authProject && browserSensitive) {
        reasons.add('browser-sensitive-change');
      }
    }

    if (auth && changed.size) {
      if (!observed.length) {
        reasons.add('empty-function-intersection');
      } else if (observedIndices.size < indices.size) {
        reasons.add('unobserved-changed-function');
      }
    }

    const functionLevel = reasons.size ? phase1 : observed;

    return {
      project: inv.suite.project,
      browser,
      phase1,
      observed,
      functionLevel,
      added: functionLevel.filter((file) => !phase1.includes(file)),
      fallback: [...reasons].sort(),
      phase1Estimate: estimate(browser, phase1, durations),
      functionEstimate: estimate(browser, functionLevel, durations),
    };
  });
}

export function compare(options: Options) {
  const { base, head, map, diff } = options;
  const state = evidence(options);
  const rows = options.inventories.flatMap((inventory) => compareInventory(options, inventory, state));

  return {
    mode: 'shadow' as const,
    base,
    head,
    mapBase: map?.baseSha ?? null,
    incomplete: map?.incomplete,
    diff,
    rows,
  };
}

export type Comparison = ReturnType<typeof compare>;

const describeEstimate = ({ count, estimatedMs }: Estimate): string =>
  estimatedMs === undefined ? String(count) : `${count} (${(estimatedMs / 1000).toFixed(1)}s)`;

export function summary(report: Comparison): string {
  return [
    `SHADOW ${report.base.slice(0, 8)}..${report.head.slice(0, 8)}  map ${report.mapBase?.slice(0, 8) ?? 'none'}`,
    ...report.rows.map(
      (row) =>
        `${row.project}/${row.browser}: ${describeEstimate(row.phase1Estimate)} -> ${describeEstimate(row.functionEstimate)}` +
        `  observed ${row.observed.length}${row.fallback.length ? `  fallback ${row.fallback.join(', ')}` : ''}`,
    ),
  ].join('\n');
}
