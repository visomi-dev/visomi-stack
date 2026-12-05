import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';

import {
  baseline,
  captureDirectory,
  configFingerprint,
  environment,
  repoFile,
  roles,
  runtimeFingerprint,
  safeSpec,
  schema,
  specId,
  writeJson,
  type Manifest,
} from './model';

function key(test: TestCase): string | undefined {
  const project = test.parent.project()?.name;
  const file = repoFile(test.location.file);

  if (!project || !Object.hasOwn(roles, project) || !file) {
    return;
  }

  const id = specId(project, file);

  return safeSpec(id) ? id : undefined;
}

export default class PilotReporter implements Reporter {
  private readonly directory = captureDirectory(process.env[environment]!);
  private readonly specs: Manifest['specs'] = {};

  private baseSha = '';

  onBegin(config: FullConfig, suite: Suite): void {
    if (config.workers !== 1) {
      throw new Error('coverage_requires_one_playwright_worker');
    }

    this.baseSha = baseline();
    writeFileSync(join(this.directory, 'run'), '', { mode: 0o600, flag: 'wx' });
    for (const test of suite.allTests()) {
      const id = key(test);

      if (!id) {
        continue;
      }

      this.specs[id] ??= { expected: 0, passed: 0, attempts: 0, durationMs: 0 };
      this.specs[id].expected++;
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const id = key(test);

    if (!id || !this.specs[id]) {
      return;
    }

    const spec = this.specs[id];

    spec.attempts++;

    if (!(result.status === 'passed' && test.expectedStatus === 'passed')) {
      return;
    }

    spec.passed++;
    spec.durationMs += result.duration;
  }

  onEnd(result: FullResult): void {
    if (!this.baseSha) {
      return;
    }

    writeJson(join(this.directory, 'manifest.json'), {
      schema,
      baseSha: this.baseSha,
      fingerprints: { config: configFingerprint(this.baseSha), runtime: runtimeFingerprint() },
      specs: this.specs,
      passed: result.status === 'passed' && baseline() === this.baseSha,
    });
  }
}
