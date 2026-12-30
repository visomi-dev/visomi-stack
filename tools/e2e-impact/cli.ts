import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { authMatrix } from './auth-groups';
import { durationErrors, type Durations, mergeDurations, readSummaries } from './durations';
import { type CiSelection, e2eNxArgs } from './execution';
import { gitSnapshot } from './git-snapshot';
import { buildImportGraph, type ImportGraph, type Snapshot } from './import-graph';
import {
  authStressJobs,
  coverageErrors,
  type Inventory,
  planSelection,
  selectionJobs,
  type Spec,
  type Suite,
} from './impact';
import { suites } from './map';

const cwd = resolve(import.meta.dirname, '../..');
const base = process.env['NX_BASE'] ?? 'origin/main';
const head = process.env['NX_HEAD'] ?? 'HEAD';
const maxBuffer = 10 * 1024 * 1024;
const authSuite = suites.find(({ auth }) => auth)!;
const durationsFile = join(import.meta.dirname, 'durations.json');

function readDurations(): Durations {
  return JSON.parse(readFileSync(durationsFile, 'utf8'));
}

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

function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function revisions(): { ancestor: string; headCommit: string } {
  const baseCommit = git('rev-parse', '--verify', '--end-of-options', `${base}^{commit}`).trim();
  const headCommit = git('rev-parse', '--verify', '--end-of-options', `${head}^{commit}`).trim();
  let ancestor = baseCommit;

  // Match Nx's merge-base, fork-point and direct diff fallback order.
  try {
    ancestor = git('merge-base', baseCommit, headCommit).trim();
  } catch {
    try {
      ancestor = git('merge-base', '--fork-point', base, headCommit).trim();
    } catch {
      // Repositories without a shared ancestor can still compare the two trees.
    }
  }

  return { ancestor, headCommit };
}

function workspaceSnapshot(): Snapshot {
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0')
    .filter((file) => file && existsSync(join(cwd, file)));
  const tracked = new Set(files);

  return {
    files,
    read: (file) => (tracked.has(file) ? readFileSync(join(cwd, file), 'utf8') : undefined),
  };
}

async function plannedSelection(full: boolean, explicitFiles: string[] = []) {
  if (full) {
    return planSelection([], true);
  }

  const { ancestor, headCommit } = revisions();
  const files = explicitFiles.length
    ? explicitFiles
    : git('diff', '--name-only', '--no-renames', '--relative', '-z', ancestor, headCommit, '.')
        .split('\0')
        .filter(Boolean);
  const before = gitSnapshot(cwd, ancestor);
  const after = explicitFiles.length ? workspaceSnapshot() : gitSnapshot(cwd, headCommit);
  const { parseTemplate } = await import('astro-eslint-parser');
  let graphs: ImportGraph[] | undefined;

  return planSelection(files, false, {
    before,
    after,
    graphs: () =>
      (graphs ??= [buildImportGraph(cwd, before, parseTemplate), buildImportGraph(cwd, after, parseTemplate)]),
    affectedProjects: (configs) => nxProjects(['--affected', '--stdin'], `${configs.join('\n')}\n`),
  });
}

function explain(plan: ReturnType<typeof planSelection>): void {
  const reasons = plan.full ? plan.reasons.filter((reason) => reason.startsWith('runAll:')) : plan.reasons;

  for (const reason of reasons) {
    // Quote values so a path or XLIFF id cannot inject a CI workflow command.
    console.error(`E2E impact: ${JSON.stringify(reason)}`);
  }
}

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

function listTests(suite: Suite): PlaywrightReport {
  return JSON.parse(
    execFileSync('pnpm', ['exec', 'playwright', 'test', '--config', suite.root, '--list', '--reporter=json'], {
      cwd,
      env: {
        ...process.env,
        E2E_AUTH: suite.auth ? 'inventory' : 'false',
        E2E_TELEMETRY_DIR: join(cwd, 'tmp/e2e-impact-list'),
      },
      encoding: 'utf8',
      timeout: 45000,
      maxBuffer,
    }),
  );
}

function inventory(suite: Suite): Inventory {
  const report = listTests(suite);

  return {
    suite,
    specs: discoveredSpecs(report.suites, report.config.rootDir),
    browsers: report.config.projects.map(({ name }) => name).sort(),
  };
}

function nxProjects(args: string[], input?: string): Suite['project'][] {
  const projects: Suite['project'][] = JSON.parse(
    execFileSync('pnpm', ['nx', 'show', 'projects', '-t', 'e2e', '--exclude=tag:platform:*', '--json', ...args], {
      cwd,
      input,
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

async function gatedSelection(full: boolean, project?: string) {
  const plan = await plannedSelection(full);
  const projects = nxProjects(plan.allProjects ? [] : ['--affected', `--base=${base}`, `--head=${head}`]);
  const eligible = suites.filter(
    (suite) =>
      (projects.includes(suite.project) || plan.projects.has(suite.project)) && (!project || suite.project === project),
  );

  explain(plan);

  const inventories = eligible.map(inventory);
  const jobs = selectionJobs(plan, inventories).filter(({ specs }) => specs !== 'none');

  return { jobs, inventories };
}

function prAuthChanges(prBase: string | undefined, prHead: string | undefined): string[] {
  if (!prBase || !prHead) {
    throw new Error('Expected the pull request base and head revisions.');
  }

  // GitHub's PR diff starts at the merge base of the PR's own base and head.
  return git(
    'diff',
    '--name-only',
    '--no-renames',
    '--diff-filter=AMT',
    '-z',
    '--end-of-options',
    `${prBase}...${prHead}`,
    '--',
    `${authSuite.root}/${authSuite.testDir}`,
  )
    .split('\0')
    .filter(Boolean);
}

function run(selection: CiSelection, reuseBuild = false): void {
  if (selection.specs === 'none') {
    return;
  }

  const recordDurations = Boolean(process.env['E2E_TIMINGS_FILE']);
  const args = e2eNxArgs(selection, recordDurations);
  let passed = false;

  if (reuseBuild) {
    args.push('--excludeTaskDependencies');
  }

  try {
    execFileSync('pnpm', args, { cwd, stdio: 'inherit', timeout: 30 * 60 * 1000 });

    passed = true;
  } finally {
    if (selection.single) {
      run(selection.single, passed);
    }
  }
}

async function ciMatrix(mode: string | undefined, prBase: string | undefined, prHead: string | undefined) {
  const { jobs, inventories } = await gatedSelection(mode === 'full');
  const authInventory = inventories.find(({ suite }) => suite.auth);
  const durations = readDurations();
  const groups = authInventory ? authMatrix(jobs, authInventory, durations) : [];
  const stress = authStressJobs(
    mode,
    () => prAuthChanges(prBase, prHead),
    () => authInventory ?? inventory(authSuite),
  );

  return {
    e2e: jobs.filter(({ browser }) => !browser),
    auth: [...groups, ...stress.map((job) => ({ ...job, repeatEach: 3 }))],
  };
}

async function guardErrors(): Promise<string[]> {
  const snapshot = workspaceSnapshot();
  const { files } = snapshot;
  const { parseTemplate } = await import('astro-eslint-parser');
  const graph = buildImportGraph(cwd, snapshot, parseTemplate);
  const errors = [...coverageErrors(files, suites.map(inventory)), ...durationErrors(files, readDurations())];

  if (graph.unreadable) {
    errors.push(`${graph.unreadable}: keep E2E import targets readable for affected selection`);
  }

  return errors;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case 'guard': {
      const errors = await guardErrors();

      if (errors.length) {
        console.error(errors.join('\n'));
        process.exitCode = 1;
      } else {
        console.log('E2E tags, source mappings and timings match the current workspace.');
      }

      break;
    }
    case 'select': {
      const plan = await plannedSelection(false, args);

      explain(plan);
      console.log(JSON.stringify(selectionJobs(plan, suites.map(inventory)), null, 2));
      break;
    }
    case 'ci': {
      const [mode, prBase, prHead] = args;
      const matrix = await ciMatrix(mode, prBase, prHead);

      console.log(JSON.stringify(matrix));
      break;
    }
    case 'merge-durations': {
      const [directory] = args;

      if (!directory) {
        throw new Error('Expected a directory of downloaded E2E duration summaries.');
      }

      const durations = mergeDurations(readSummaries(directory));

      writeFileSync(durationsFile, `${JSON.stringify(durations, null, 2)}\n`);
      break;
    }
    case 'execute':
      run(JSON.parse(args[0] ?? ''));
      break;
    case 'run': {
      const [project] = args;

      if (project !== undefined && suites.every((suite) => suite.project !== project)) {
        throw new Error(`Unknown E2E project: ${project}`);
      }

      const { jobs } = await gatedSelection(false, project);

      if (!jobs.length) {
        console.log(`No affected E2E specs${project ? ` for ${project}` : ''}.`);
      }

      for (const job of jobs) {
        run(job);
      }
      break;
    }
    default:
      throw new Error(
        'Expected guard, select [files...], ci [affected|full|pull_request <base> <head>], merge-durations <directory>, execute <selection>, or run [project].',
      );
  }
}

void main();
