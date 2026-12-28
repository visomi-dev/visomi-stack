import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { vi } from 'vitest';

import { runCli } from './cli';
import { renderStackSchema } from './spec/config';
import { spec } from './spec/spec';
import type { Report } from './check';

let root: string;

const pkg = {
  devEngines: { runtime: { name: 'node', version: '24.x' } },
  devDependencies: { nx: `${spec.tools.nx}.0` },
};
const pkgFixed = { ...pkg, packageManager: 'pnpm@12.15.0' };
const manager = { rule: 'versions/package-manager', path: 'package.json' };
const legacyApp = { rule: 'layout/app-path', path: 'apps/worker' };

function write(path: string, contents: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), contents);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stack-check-'));
  execFileSync('git', ['init', '--quiet', root], { stdio: 'pipe' });
  write('package.json', JSON.stringify(pkgFixed));
  write(
    'stack.json',
    `{"$schema":"./stack.schema.json","stack":"${spec.version}","profiles":["jobs"],"deployables":[],"exceptions":[]}`,
  );
  write('stack-baseline.json', '[]');
  write(
    '.github/workflows/ci.yaml',
    'jobs: { verify: { steps: [{ run: "pnpm nx run-many -t lint typecheck test build stack-check" }] } }',
  );
  write('.husky/pre-commit', 'pnpm exec lint-staged');
  write('.husky/commit-msg', 'pnpm exec commitlint');
  write('.husky/pre-push', 'pnpm nx affected -t lint \\\n typecheck');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('prints help and version without scanning the repository', () => {
  const missing = join(root, 'missing');

  expect(runCli(['--help'], missing)).toEqual({ code: 0, output: expect.stringMatching(/^Usage: stack-check/u) });
  expect(runCli(['--version'], missing)).toEqual({ code: 0, output: `${spec.version}\n` });
});

it('returns exit 0 on a conforming repository and exit 1 on a new error', () => {
  expect(runCli([], root)).toEqual({ code: 0, output: 'Stack check passed.\n' });
  write('package.json', JSON.stringify(pkg));
  const result = runCli(['--json', '--sarif', 'report.sarif'], root);
  const report: Report = JSON.parse(result.output);

  expect(result.code).toBe(1);
  expect(report.findings).toEqual([expect.objectContaining({ ...manager, status: 'open' })]);
  expect(JSON.parse(readFileSync(join(root, 'report.sarif'), 'utf8'))).toMatchObject({
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: 'stack-check', version: spec.version } },
        results: [
          {
            ruleId: manager.rule,
            message: { text: expect.any(String) },
            level: 'error',
            locations: [{ physicalLocation: { artifactLocation: { uri: 'package.json' } } }],
            suppressions: [],
          },
        ],
      },
    ],
  });
});

it('initializes exactly once, guards baseline growth, and only removes fixed entries', () => {
  const path = join(root, 'stack-baseline.json');

  expect(runCli(['--init-baseline'], root).code).toBe(1);
  rmSync(path);
  write('package.json', JSON.stringify(pkg));
  expect(runCli(['--init-baseline'], root).code).toBe(0);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([manager]);

  write('base.json', '[]');
  expect(runCli(['--base-baseline', 'base.json'], root).output).toContain('Baseline grew');
  write('base.json', JSON.stringify([manager]));
  expect(runCli(['--base-baseline', 'base.json'], root).code).toBe(0);
  write('package.json', JSON.stringify(pkgFixed));
  write('apps/worker/project.json', '{"name":"worker"}');
  expect(runCli([], root).output).toContain('Stale baseline entry');
  expect(runCli(['--update-baseline'], root).code).toBe(1);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual([]);
  expect(runCli(['--base-baseline', 'base.json'], root).output).not.toContain('Baseline grew');
});

it('reports accepted baseline suppressions and stale entries in SARIF', () => {
  write('package.json', JSON.stringify(pkg));
  write('stack-baseline.json', JSON.stringify([manager, legacyApp]));
  const result = runCli(['--sarif', 'report.sarif'], root);

  expect(result.code).toBe(1);
  expect(JSON.parse(readFileSync(join(root, 'report.sarif'), 'utf8'))).toMatchObject({
    runs: [
      {
        results: [{ suppressions: [{ kind: 'external', status: 'accepted', justification: 'baseline' }] }],
        invocations: [
          {
            executionSuccessful: false,
            toolExecutionNotifications: [{ message: { text: expect.stringContaining('Stale baseline entry') } }],
          },
        ],
      },
    ],
  });
});

it('keeps open warning findings advisory and uses warning in SARIF', () => {
  const rule = spec.rules.find(({ id }) => id === manager.rule)!;

  rule.severity = 'warn';

  try {
    write('package.json', JSON.stringify(pkg));
    expect(runCli(['--sarif', 'report.sarif'], root).code).toBe(0);
    expect(JSON.parse(readFileSync(join(root, 'report.sarif'), 'utf8'))).toMatchObject({
      runs: [{ results: [{ level: 'warning' }] }],
    });
  } finally {
    rule.severity = 'error';
  }
});

it('reports invalid config and argument errors', () => {
  expect(runCli(['--unknown'], root).code).toBe(1);
  expect(runCli(['--init-baseline', '--update-baseline'], root).output).toContain('Use at most one');
  expect(runCli(['--update-baseline', '--base-baseline', 'base.json'], root).code).toBe(1);
  expect(runCli(['--sarif', 'missing/report.sarif'], root).output).toContain('Could not write the SARIF file');
  rmSync(join(root, 'stack.json'));
  expect(runCli(['--json'], root).output).toContain('stack.json is missing');
  write('stack.json', '{');
  expect(runCli([], root).output).toContain('stack.json is invalid JSON');
});

it('runs the executable entry point with command-line arguments', async () => {
  const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root);
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const argv = process.argv;
  const exitCode = process.exitCode;

  try {
    process.argv = [...argv.slice(0, 2), '--json'];

    await import('./main');

    expect(process.exitCode).toBe(0);
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('"failed": false'));
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    cwd.mockRestore();
    stdout.mockRestore();
  }
});

it('keeps the checked-in schema and package version in sync with the spec', async () => {
  const schemaPath = new URL('../stack.schema.json', import.meta.url);
  const actual = JSON.parse(readFileSync(schemaPath, 'utf8'));

  expect(actual).toEqual(JSON.parse(renderStackSchema()));
  expect(actual.required).not.toContain('checks');
  expect(actual.properties.checks).toMatchObject({ enum: ['github', 'local'], default: 'github' });
  expect(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))).toMatchObject({
    version: spec.version,
  });
  const exports = await import('./index');

  expect(exports).toHaveProperty('spec', spec);
});

it('writes the generated schema to the package root', async () => {
  const writeSchema = vi.fn();

  vi.doMock('node:fs', () => ({ writeFileSync: writeSchema }));

  try {
    await import('./spec/generate-schema');

    expect(writeSchema).toHaveBeenCalledWith(new URL('../stack.schema.json', import.meta.url), renderStackSchema());
  } finally {
    vi.doUnmock('node:fs');
  }
});
