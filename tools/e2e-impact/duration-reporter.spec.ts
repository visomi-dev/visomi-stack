import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { workspaceRoot } from '@nx/devkit';
import type { TestCase, TestResult } from '@playwright/test/reporter';
import { expect, test, vi } from 'vitest';

import DurationReporter from './duration-reporter';
import { readSummaries, summaryFilename } from './durations';

function result(status: TestResult['status'], duration: number, workerIndex = 0): TestResult {
  return { status, duration, workerIndex } as TestResult;
}

test('records intentional skips and retries without counting tests that never ran', () => {
  const directory = mkdtempSync(join(tmpdir(), 'e2e-duration-reporter-'));
  const reporter = new DurationReporter();
  const project = 'auth-webkit';
  const staticSkip = 'auth/static-skip.auth.spec.ts';
  const runtimeSkip = 'auth/runtime-skip.auth.spec.ts';
  const retry = 'auth/retry.auth.spec.ts';

  function testCase(file: string, expectedStatus: TestCase['expectedStatus'] = 'passed', browser = project): TestCase {
    return {
      id: file,
      expectedStatus,
      location: { file: join(workspaceRoot, file), line: 1, column: 1 },
      parent: { project: () => ({ name: browser }) },
    } as TestCase;
  }

  try {
    vi.stubEnv('E2E_TIMINGS_FILE', join(directory, summaryFilename));
    reporter.onTestEnd(testCase(staticSkip, 'skipped'), result('skipped', 0, -1));
    reporter.onTestEnd(testCase(runtimeSkip, 'skipped'), result('skipped', 2));
    reporter.onTestEnd(testCase(retry), result('failed', 20));
    reporter.onTestEnd(testCase(retry, 'skipped'), result('skipped', 1));
    reporter.onTestEnd(testCase('auth/unstarted.auth.spec.ts'), result('skipped', 0, -1));
    reporter.onTestEnd(testCase('auth/interrupted.auth.spec.ts'), result('interrupted', 0, -1));
    reporter.onEnd();

    const single = new DurationReporter();
    const entry = 'auth/single/entry.spec.ts';

    single.onTestEnd(testCase(entry, 'passed', 'single-webkit'), result('passed', 5));
    single.onEnd();

    expect(readSummaries(directory)).toEqual([
      [
        { project, file: staticSkip, durationMs: 0, tests: 1 },
        { project, file: runtimeSkip, durationMs: 2, tests: 1 },
        { project, file: retry, durationMs: 21, tests: 1 },
        { project: 'single-webkit', file: entry, durationMs: 5, tests: 1 },
      ],
    ]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});
