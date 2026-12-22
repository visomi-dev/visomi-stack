import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { baselineFile, checkRepository, parseBaseline, type BaselineMode, type Report } from './check';
import { humanReport, sarifReport } from './report';
import type { Snapshot } from './snapshot';
import { spec } from './spec/spec';

function snapshotAt(root: string): Snapshot {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    },
  );
  const files = listed
    .split('\0')
    .filter((file) => file && lstatSync(resolve(root, file), { throwIfNoEntry: false })?.isFile());
  const available = new Set(files);

  return {
    files: files.sort(),
    read(path) {
      return available.has(path) ? readFileSync(resolve(root, path), 'utf8') : undefined;
    },
  };
}

const options = {
  help: { type: 'boolean' },
  version: { type: 'boolean' },
  json: { type: 'boolean' },
  sarif: { type: 'string' },
  'init-baseline': { type: 'boolean' },
  'update-baseline': { type: 'boolean' },
  'base-baseline': { type: 'string' },
} as const;

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

type CliOptions = ReturnType<typeof parseArgs<{ options: typeof options }>>['values'];

function executeCheck(values: CliOptions, root: string): Report {
  const initialize = values['init-baseline'];
  const update = values['update-baseline'];
  const baseFile = values['base-baseline'];

  if ([initialize, update, baseFile !== undefined].filter(Boolean).length > 1) {
    throw new Error('Use at most one of --init-baseline, --update-baseline, and --base-baseline.');
  }

  const base =
    baseFile === undefined ? undefined : parseBaseline(JSON.parse(readFileSync(resolve(root, baseFile), 'utf8')));
  let mode: BaselineMode = 'check';

  if (initialize) {
    mode = 'init';
  } else if (update) {
    mode = 'update';
  }

  const { report, nextBaseline } = checkRepository(snapshotAt(root), mode, base);

  if (mode !== 'check' && report.problems.length === 0) {
    writeFileSync(resolve(root, baselineFile), json(nextBaseline), { flag: initialize ? 'wx' : 'w' });
  }

  return report;
}

export function runCli(args: string[], root: string): { code: number; output: string } {
  let values: CliOptions | undefined;
  let report: Report;

  try {
    ({ values } = parseArgs({ args, options }));

    if (values.help) {
      return {
        code: 0,
        output:
          'Usage: stack-check [--json] [--sarif <file>] [--init-baseline | --update-baseline | --base-baseline <file>] [--help | --version]\n',
      };
    }

    if (values.version) {
      return { code: 0, output: `${spec.version}\n` };
    }

    report = executeCheck(values, root);
  } catch (error) {
    report = { findings: [], problems: [error instanceof Error ? error.message : String(error)], failed: true };
  }

  if (values?.sarif !== undefined) {
    try {
      writeFileSync(resolve(root, values.sarif), json(sarifReport(report)));
    } catch {
      report.problems.push('Could not write the SARIF file.');
      report.failed = true;
    }
  }

  return { code: report.failed ? 1 : 0, output: values?.json ? json(report) : `${humanReport(report)}\n` };
}
