import { execFileSync } from 'node:child_process';
import { join, relative, resolve, sep } from 'node:path';

import type { Inventory, Spec, Suite } from './impact';
import { suites } from './map';

const cwd = resolve(import.meta.dirname, '../..');
const maxBuffer = 10 * 1024 * 1024;

type ReportSuite = {
  suites?: ReportSuite[];
  specs?: {
    file: string;
    line: number;
    tags: string[];
    tests: { projectName: string }[];
  }[];
};

type PlaywrightReport = {
  config: { rootDir: string; projects: { name: string }[] };
  suites: ReportSuite[];
};

function discoveredSpecs(tree: ReportSuite[], root: string): Spec[] {
  return tree.flatMap((suite) => [
    ...(suite.specs ?? []).map(({ file, line, tags, tests }) => ({
      file: relative(cwd, resolve(root, file)).split(sep).join('/'),
      line,
      tags: tags.map((tag) => `@${tag}`),
      browsers: tests.map(({ projectName }) => projectName),
    })),
    ...discoveredSpecs(suite.suites ?? [], root),
  ]);
}

export function inventory(suite: Suite): Inventory {
  const report: PlaywrightReport = JSON.parse(
    execFileSync('pnpm', ['exec', 'playwright', 'test', '--config', suite.root, '--list', '--reporter=json'], {
      cwd,
      env: {
        ...process.env,
        VISOMI_E2E_COVERAGE: '',
        VISOMI_AUTH_E2E: String(suite.auth),
        VISOMI_E2E_TELEMETRY_DIR: join(cwd, 'tmp/e2e-impact-list'),
      },
      encoding: 'utf8',
      timeout: 45000,
      maxBuffer,
    }),
  );

  return {
    suite,
    specs: discoveredSpecs(report.suites, report.config.rootDir),
    browsers: report.config.projects.map(({ name }) => name).sort(),
  };
}

export function nxProjects(affected: string[] = []): string[] {
  const projects: string[] = JSON.parse(
    execFileSync('pnpm', ['nx', 'show', 'projects', '-t', 'e2e', '--json', ...affected], {
      cwd,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer,
    }),
  );

  for (const project of projects) {
    if (suites.every((suite) => !(suite.project === project))) {
      throw new Error(`Missing E2E suite for ${project}`);
    }
  }

  return projects;
}
