import { resolve } from 'node:path';

import type { Selection } from './impact';

export type CiSelection = Selection & { group?: string; repeatEach?: number; single?: Selection };

function specFilters(specs: Selection['specs']): string[] {
  return Array.isArray(specs) ? specs.map((file) => `/${RegExp.escape(file)}$`) : [];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function e2eNxArgs({ project, browser, specs, repeatEach }: CiSelection, recordDurations = false): string[] {
  const nxArgs = ['nx', 'run', `${project}:e2e`];
  const playwrightArgs: string[] = [];

  if (browser) {
    nxArgs.push(browser.startsWith('single-') ? '--configuration=auth-single' : '--configuration=auth');
    playwrightArgs.push('--fail-on-flaky-tests', `--project=${browser}`);

    if (repeatEach !== undefined) {
      if (!Number.isSafeInteger(repeatEach) || repeatEach < 1) {
        throw new Error('Expected a positive auth repeat count.');
      }

      playwrightArgs.push(`--repeat-each=${repeatEach}`, '--retries=0');
    }
  }

  if (recordDurations && repeatEach === undefined) {
    // A cached result has no fresh durations to record.
    nxArgs.push('--skip-nx-cache');
    // Playwright adds its default console reporter when the configured reporter is silent.
    playwrightArgs.push(shellQuote(`--reporter=${resolve(import.meta.dirname, 'duration-reporter.ts')}`));
  }

  if (specs !== 'all') {
    // The site's telemetry project normally runs as a dependency to get a fresh intake budget.
    // Keep that ordering whenever telemetry is selected and suppress the dependency otherwise.
    if (project === 'web-site' && !specs.includes('apps/web/site/e2e/telemetry.spec.ts')) {
      playwrightArgs.push('--no-deps');
    }

    // Nx run-commands passes --args to a shell. Escape both the regex and its shell argument.
    playwrightArgs.push(...specFilters(specs).map(shellQuote));
  }

  if (playwrightArgs.length) {
    // Nx strips the outer quotes from --args before run-commands hands the value to the shell.
    nxArgs.push(`--args="${playwrightArgs.join(' ')}"`);
  }

  return nxArgs;
}
