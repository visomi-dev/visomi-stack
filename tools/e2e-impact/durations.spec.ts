import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { durationErrors, mergeDurations, readSummaries, summaryFilename } from './durations';

const a = 'apps/web/app-e2e/auth/a.auth.spec.ts';
const b = 'apps/web/app-e2e/auth/b.auth.spec.ts';
const chromium = 'auth-chromium';
const webkit = 'auth-webkit';

test('merges downloaded summaries by project and spec with sorted keys and rounded medians', () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-durations-'));

  try {
    function writeRun(run: string, chromiumMs: number, webkitMs?: number): void {
      const rows = [
        { project: webkit, file: b, durationMs: 105, tests: 1 },
        { project: chromium, file: b, durationMs: 55, tests: 2 },
        { project: chromium, file: a, durationMs: chromiumMs, tests: 1 },
        ...(webkitMs === undefined ? [] : [{ project: webkit, file: a, durationMs: webkitMs, tests: 1 }]),
      ];

      mkdirSync(join(directory, run));
      writeFileSync(join(directory, run, summaryFilename), JSON.stringify(rows));
    }

    writeRun('third', 900);
    writeRun('first', 80, 100);
    writeRun('second', 50, 101);
    writeFileSync(join(directory, 'unrelated.json'), '{}');

    const merged = mergeDurations(readSummaries(directory));

    expect(merged).toEqual({ [chromium]: { [a]: 80, [b]: 55 }, [webkit]: { [a]: 101, [b]: 105 } });
    expect(Object.keys(merged)).toEqual([chromium, webkit]);
    expect(Object.keys(merged[chromium])).toEqual([a, b]);
    expect(mergeDurations([[]])).toEqual({});
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('flags timings for removed spec paths and allows unmeasured specs', () => {
  const untimed = 'apps/web/site/e2e/example.spec.ts';

  expect(durationErrors([a, untimed], { [chromium]: { [a]: 80, [b]: 55 } })).toEqual([
    `durations.json: ${chromium} references missing spec ${b}`,
  ]);
  expect(durationErrors([a, untimed], {})).toEqual([]);
});
