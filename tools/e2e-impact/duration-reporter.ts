import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

import { workspaceRoot } from '@nx/devkit';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

import type { DurationSummary } from './durations';

export default class DurationReporter implements Reporter {
  private readonly files = new Map<string, { row: DurationSummary[number]; testIds: Set<string> }>();

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name;
    // Playwright can skip a whole job without starting a worker when every test is marked skipped.
    const intentionallySkipped = result.status === 'skipped' && test.expectedStatus === 'skipped';

    if (project === undefined || result.duration < 0 || (result.workerIndex === -1 && !intentionallySkipped)) {
      return;
    }

    const file = relative(workspaceRoot, test.location.file).split(sep).join('/');
    const key = JSON.stringify([project, file]);
    const entry = this.files.get(key) ?? {
      row: { project, file, durationMs: 0, tests: 0 },
      testIds: new Set<string>(),
    };

    entry.row.durationMs += result.duration;
    entry.testIds.add(test.id);
    this.files.set(key, entry);
  }

  onEnd(): void {
    const output = process.env['E2E_TIMINGS_FILE'];

    if (!output) {
      return;
    }

    const rows = [...this.files.values()].map(({ row, testIds }) => ({ ...row, tests: testIds.size }));

    const previous = existsSync(output) ? (JSON.parse(readFileSync(output, 'utf8')) as DurationSummary) : [];
    const projects = new Set(rows.map(({ project }) => project));
    const combined = [...previous.filter(({ project }) => !projects.has(project)), ...rows];

    writeFileSync(output, `${JSON.stringify(combined, null, 2)}\n`);
  }

  printsToStdio(): boolean {
    return false;
  }
}
