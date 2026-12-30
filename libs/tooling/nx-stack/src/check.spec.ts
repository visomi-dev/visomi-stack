import { readFileSync } from 'node:fs';

import { checkRepository, parseBaseline } from './check';
import { stackConfigSchema } from './spec/config';
import { spec } from './spec/spec';
import type { Snapshot } from './snapshot';
import type { BaselineEntry } from './spec/config';

const files: Record<string, string> = {
  'stack.json': JSON.stringify({
    $schema: './stack.schema.json',
    stack: spec.version,
    profiles: ['web', 'jobs'],
    deployables: [{ name: 'web-api', projects: ['web-api'], image: 'Dockerfile' }],
    exceptions: [],
  }),
  'stack-baseline.json': '[]',
  'package.json': JSON.stringify({
    engines: { node: '24.x' },
    packageManager: 'pnpm@12.15.0',
    devDependencies: { nx: `${spec.tools.nx}.10`, '@nx/js': `~${spec.tools.nx}.2`, '@angular/compiler-cli': '^22.2.0' },
  }),
  'apps/web/api/project.json': '{"name":"web-api"}',
  'apps/web/api-e2e/project.json': '{"name":"web-api-e2e"}',
  'apps/jobs/worker/project.json': '{"name":"jobs-worker"}',
  'libs/backend/db/project.json': '{"name":"backend-db"}',
  '.github/workflows/verify.yml': [
    'jobs:',
    '  verify:',
    '    steps:',
    '      - run: pnpm nx affected -t lint,typecheck',
    '      - run: pnpm nx run-many --targets test build',
    '      - run: pnpm nx run nx-stack:stack-check',
  ].join('\n'),
  '.husky/pre-commit': 'run_hook lint-staged',
  '.husky/commit-msg': 'run_hook commitlint --edit "$1"',
  '.husky/pre-push': 'run_hook nx affected -t lint typecheck --base=main',
  Dockerfile: [
    `ARG BASE=node:24@sha256:${'a'.repeat(64)}`,
    'FROM ${BASE} AS runtime',
    'USER node:node',
    'HEALTHCHECK --interval=30s CMD curl http://localhost/healthz',
    'FROM runtime AS final',
  ].join('\n'),
};

function fixture(edits: Record<string, string | undefined> = {}): Snapshot {
  const content = { ...files, ...edits };

  return {
    files: Object.keys(content)
      .filter((file) => content[file] !== undefined)
      .sort(),
    read: (file) => content[file],
  };
}

function config(edits: Record<string, unknown>) {
  return JSON.stringify({ ...stackConfigSchema.parse(JSON.parse(files['stack.json'])), ...edits });
}

function ciWorkflow(...scripts: string[]) {
  return JSON.stringify({ jobs: { verify: { steps: scripts.map((run) => ({ run })) } } });
}

it('keeps the published package aligned with the spec and workspace dependencies', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const workspace = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));

  expect(manifest.version).toBe(spec.version);
  expect(manifest.engines.node).toBe(spec.tools.node);
  expect(manifest.dependencies).toEqual({
    typescript: workspace.devDependencies.typescript,
    yaml: workspace.dependencies.yaml,
    zod: workspace.dependencies.zod,
  });
});

const drift: BaselineEntry = { rule: 'layout/app-path', path: 'apps/worker' };
const worker = { 'apps/worker/project.json': '{"name":"worker"}' };
const exception = {
  rule: drift.rule,
  paths: [drift.path],
  reason: 'Scheduled move',
  decision: 'docs/adr/move.md#decision',
};

describe('v0 rules', () => {
  it('passes a conforming web and jobs fixture and documents every rule', () => {
    expect(checkRepository(fixture()).report).toEqual({ findings: [], problems: [], failed: false });
    const docs = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

    for (const rule of spec.rules) {
      expect(docs.toLowerCase()).toContain(`### ${rule.docsAnchor.slice(1).replaceAll('-', ' ')}\n`);
    }
  });

  it.each(['apple', 'android', 'windows', 'linux'])('accepts a %s app and its E2E sibling', (platform) => {
    const snapshot = fixture({
      [`apps/${platform}/demo/project.json`]: JSON.stringify({ name: `${platform}-demo` }),
      [`apps/${platform}/demo-e2e/project.json`]: JSON.stringify({ name: `${platform}-demo-e2e` }),
    });

    expect(checkRepository(snapshot).report).toEqual({ findings: [], problems: [], failed: false });
  });

  it.each(['apps/ios/demo', 'apps/macos/demo', 'apps/android', 'apps/android/demo/nested', 'apps/Android/demo'])(
    'rejects the app path %s',
    (path) => {
      const { report } = checkRepository(fixture({ [`${path}/project.json`]: '{"name":"demo"}' }));

      expect(report.findings).toContainEqual(
        expect.objectContaining({
          rule: 'layout/app-path',
          path,
          message: 'Place the application at apps/<web|jobs|cli|apple|android|windows|linux>/<name>.',
          status: 'open',
          severity: 'error',
        }),
      );
      expect(report.failed).toBe(true);
    },
  );

  it.each([
    ['layout/app-path', 'apps/worker', worker],
    ['layout/kebab-case', 'libs/Bad_Path/db', { 'libs/Bad_Path/db/project.json': '{"name":"database"}' }],
    ['layout/kebab-case', 'apps/android/Demo', { 'apps/android/Demo/project.json': '{"name":"android-Demo"}' }],
    [
      'layout/e2e-sibling',
      'apps/web/helper',
      { 'apps/web/helper/project.json': '{"name":"helper","tags":["type:e2e"]}' },
    ],
    ['layout/project-name', 'apps/web/api', { 'apps/web/api/project.json': '{"name":"api"}' }],
    ['layout/project-name', 'apps/android/demo', { 'apps/android/demo/project.json': '{"name":"demo"}' }],
    [
      'versions/package-manager',
      'package.json',
      { 'package.json': JSON.stringify({ engines: { node: '24.x' }, devDependencies: { nx: `${spec.tools.nx}.0` } }) },
    ],
    [
      'versions/node',
      'package.json',
      { 'package.json': '{"engines":{"node":"22.x"},"devEngines":{"runtime":{"name":"node","version":"24.x"}}}' },
    ],
    [
      'versions/nx',
      'package.json',
      { 'package.json': JSON.stringify({ dependencies: { nx: `${spec.tools.nx}.0`, '@nx/js': '24.0.1' } }) },
    ],
    ['versions/angular', 'package.json', { 'package.json': '{"optionalDependencies":{"@angular/core":"22.1.0"}}' }],
    ['versions/stack', 'stack.json', { 'stack.json': config({ stack: '0.0.9' }) }],
    [
      'automation/ci-steps',
      '.github/workflows',
      { '.github/workflows/verify.yml': 'jobs: { check: { steps: [{ name: lint, run: echo typecheck }] } }' },
    ],
    ['automation/git-hooks', '.husky/pre-commit', { '.husky/pre-commit': '# run_hook lint-staged' }],
    ['automation/git-hooks', '.husky/commit-msg', { '.husky/commit-msg': 'echo commitlint' }],
    ['automation/git-hooks', '.husky/pre-push', { '.husky/pre-push': 'pnpm nx run-many -t lint typecheck' }],
    ['images/file', 'Dockerfile', { Dockerfile: undefined }],
    [
      'images/base-pin',
      'Dockerfile',
      {
        Dockerfile:
          'FROM registry.example:5000/base\nFROM node:latest\nUSER node\nHEALTHCHECK CMD curl http://localhost/healthz',
      },
    ],
    ['images/non-root', 'Dockerfile', { Dockerfile: 'FROM node:24 AS build\nUSER node\nFROM node:24\nUSER 000:1' }],
    ['images/healthcheck', 'Dockerfile', { Dockerfile: `${files.Dockerfile}\nHEALTHCHECK NONE` }],
  ] as const)('flags %s at %s', (rule, path, edits) => {
    const { report } = checkRepository(fixture(edits));

    expect(report.findings).toContainEqual(expect.objectContaining({ rule, path, status: 'open', severity: 'error' }));
    expect(report.failed).toBe(true);
  });

  it('accepts CI target shorthand and the guarded workspace selector', () => {
    const snapshot = fixture({
      '.github/workflows/verify.yml':
        'jobs: { verify: { steps: [{ run: "pnpm nx lint web-api" }, { run: \'pnpm nx "$NX_TASK_COMMAND" -t typecheck test build --parallel=2\' }, { run: "pnpm exec nx nx-stack:stack-check" }] }, unused: { uses: "./.github/workflows/shared.yml" } }',
    });

    expect(checkRepository(snapshot).report.findings).toEqual([]);
  });

  it('accepts the README CI snippet as the only stack-check invocation', () => {
    const docs = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const script = /^## CI\n[\s\S]*?^```bash\n([\s\S]+?)^```$/mu.exec(docs)?.[1];

    expect(script).toBeDefined();
    const snapshot = fixture({
      '.github/workflows/verify.yml': ciWorkflow('pnpm nx run-many -t lint typecheck test build', script ?? ''),
    });

    expect(checkRepository(snapshot).report.findings).toEqual([]);
  });

  it.each(['stack-check', 'pnpm exec stack-check --json', 'npx stack-check # use --help for options'])(
    'accepts %s as a CI conformance check',
    (script) => {
      const snapshot = fixture({
        '.github/workflows/verify.yml': ciWorkflow('pnpm nx run-many -t lint typecheck test build', script),
      });

      expect(checkRepository(snapshot).report.findings).toEqual([]);
    },
  );

  it.each([
    'echo stack-check',
    '# pnpm exec stack-check',
    'pnpm exec stack-check --help',
    'npx stack-check --json --version',
  ])('ignores %s as a CI conformance check', (script) => {
    const snapshot = fixture({
      '.github/workflows/verify.yml': ciWorkflow('pnpm nx run-many -t lint typecheck test build', script),
    });

    expect(checkRepository(snapshot).report.findings).toEqual([
      expect.objectContaining({
        rule: 'automation/ci-steps',
        message: 'Run these checks in CI: stack-check (CLI or Nx target).',
      }),
    ]);
  });

  it('still requires Nx for lint, typecheck, test, and build', () => {
    const snapshot = fixture({
      '.github/workflows/verify.yml': ciWorkflow('lint\ntypecheck\ntest\nbuild\npnpm exec stack-check'),
    });

    expect(checkRepository(snapshot).report.findings).toEqual([
      expect.objectContaining({
        rule: 'automation/ci-steps',
        message: 'Run these checks in CI: Nx lint, Nx typecheck, Nx test, Nx build.',
      }),
    ]);
  });

  it('ignores disabled workflow steps and rejects malformed workflows', () => {
    const disabled =
      'jobs: { verify: { if: false, steps: [{ run: "nx run-many -t lint typecheck test build stack-check" }] }, other: { steps: [{ if: "${{ false }}", run: "nx run-many -t lint typecheck test build stack-check" }] } }';
    const { report } = checkRepository(fixture({ '.github/workflows/verify.yml': disabled }));

    expect(report.findings[0]?.message).toBe(
      'Run these checks in CI: Nx lint, Nx typecheck, Nx test, Nx build, stack-check (CLI or Nx target).',
    );
    const broken = fixture({ '.github/workflows/verify.yml': 'jobs: [' });

    expect(() => checkRepository(broken)).toThrow('is not a valid workflow');
    expect(() =>
      checkRepository({ ...broken, read: (path) => (path.endsWith('.yml') ? undefined : broken.read(path)) }),
    ).toThrow('is not a valid workflow');
  });

  it('ignores workflow actions and requires target selection for Nx task batches', () => {
    const edits = {
      '.github/workflows/verify.yml':
        'jobs: { verify: { steps: [{ uses: "actions/checkout@v7" }, { run: "pnpm nx affected --parallel=2" }] } }',
      '.husky/pre-commit': undefined,
      '.husky/commit-msg': undefined,
      '.husky/pre-push': undefined,
    };
    const { report } = checkRepository(fixture(edits));

    expect(report.findings.map(({ path }) => path)).toEqual([
      '.github/workflows',
      '.husky/pre-commit',
      '.husky/commit-msg',
      '.husky/pre-push',
    ]);
  });

  it('requires a literal Railway probe and image path on the deployable service', () => {
    const Dockerfile = 'FROM node:24\nUSER node';
    const railway =
      "service(webApi, { build: { dockerfilePath: 'Dockerfile' } });\nservice('web-api', { build: { dockerfilePath: 'Dockerfile' }, deploy: settings });\nservice('web-api', { deploy: { healthcheckPath: '/healthz' } });";

    expect(checkRepository(fixture({ Dockerfile, '.railway/railway.ts': railway })).report.findings).toEqual([
      expect.objectContaining({ rule: 'images/healthcheck' }),
    ]);
  });

  it('accepts a matching Railway service but rejects another service or image', () => {
    const Dockerfile = 'FROM --platform=linux/amd64 registry:5000/base:24\nUSER 1000:1000';
    const railway =
      "service('other', { build: { dockerfilePath: 'Dockerfile' }, deploy: { healthcheckPath: '/healthz' } });\nservice('web-api', { build: { dockerfilePath: 'Dockerfile' }, deploy: { healthcheckPath: '/healthz' } });";

    expect(checkRepository(fixture({ Dockerfile, '.railway/railway.ts': railway })).report.findings).toEqual([]);
    expect(
      checkRepository(
        fixture({ Dockerfile, '.railway/railway.ts': railway.replaceAll('Dockerfile', 'Dockerfile.other') }),
      ).report.findings,
    ).toEqual([expect.objectContaining({ rule: 'images/healthcheck' })]);
  });

  it('rejects a wrong USER or a health URL that only starts with /healthz', () => {
    const Dockerfile =
      '# syntax=some-syntax\nFROM scratch AS builder\nFROM node:24\nUSER root\nHEALTHCHECK CMD curl http://localhost/healthz-old';

    expect(checkRepository(fixture({ Dockerfile })).report.findings.map(({ rule }) => rule)).toEqual([
      'images/non-root',
      'images/healthcheck',
    ]);
  });

  it('accepts a digest-only base and a final-stage numeric USER', () => {
    const Dockerfile = `FROM registry:5000/base@sha256:${'a'.repeat(64)}\nUSER 1000\nHEALTHCHECK CMD curl http://localhost/healthz`;

    expect(checkRepository(fixture({ Dockerfile })).report.findings).toEqual([]);
  });

  it('handles a Dockerfile missing FROM or a default for its image argument', () => {
    for (const Dockerfile of ['', 'FROM $UNKNOWN AS stage\nUSER 1000']) {
      expect(checkRepository(fixture({ Dockerfile })).report.findings).toContainEqual(
        expect.objectContaining({ rule: 'images/base-pin' }),
      );
    }
  });

  it('uses the common rules for a CLI and game repository and accepts Node devEngines', () => {
    const snapshot = fixture({
      'stack.json': config({ profiles: ['cli', 'game'], stack: '0.10.0' }),
      'package.json': JSON.stringify({
        devEngines: { runtime: [{ name: 'other' }, { name: 'node', version: '24.x' }] },
        packageManager: 'pnpm@12.15.0+sha512.fixture',
        dependencies: { nx: `${spec.tools.nx}.0`, '@angular/core': '21.0.0' },
      }),
      'apps/cli/tool/project.json': '{"name":"cli-tool"}',
    });

    expect(checkRepository(snapshot).report.findings).toEqual([]);
  });
});

describe('check location', () => {
  const hookChecks = 'pnpm nx affected -t lint typecheck test build\npnpm exec stack-check';
  const local = {
    'stack.json': config({ checks: 'local' }),
    '.husky/pre-push': hookChecks,
    '.github/workflows/verify.yml': undefined,
  };

  it('defaults to GitHub and accepts an explicit GitHub location', () => {
    expect(stackConfigSchema.parse(JSON.parse(files['stack.json'])).checks).toBe('github');
    expect(checkRepository(fixture({ 'stack.json': config({ checks: 'github' }) })).report.failed).toBe(false);
  });

  it.each([
    ['nx affected -t lint,typecheck', false],
    ['nx affected -t lint\nnx run-many -t typecheck', true],
    ['# nx affected -t lint\nnx affected -t typecheck', true],
  ])('checks GitHub pre-push targets in a followed script (%s)', (script, failed) => {
    const { report } = checkRepository(
      fixture({ '.husky/pre-push': 'run_hook sh tools/push.sh', 'tools/push.sh': script }),
    );

    expect(report.failed).toBe(failed);
    expect(report.findings).toEqual(
      failed ? [expect.objectContaining({ rule: 'automation/git-hooks', path: '.husky/pre-push' })] : [],
    );
  });

  it.each(['ci', null, false])('rejects an invalid check location (%s)', (checks) => {
    expect(() => checkRepository(fixture({ 'stack.json': config({ checks }) }))).toThrow('checks');
  });

  it('requires all checks in local pre-push even if workflows contain them', () => {
    const { report } = checkRepository(fixture({ 'stack.json': local['stack.json'], '.husky/pre-push': undefined }));

    expect(report.findings).toEqual([
      expect.objectContaining({
        rule: 'automation/ci-steps',
        path: '.husky/pre-push',
        message: expect.stringContaining('Run these checks from .husky/pre-push:'),
      }),
    ]);
    expect(report.failed).toBe(true);
  });

  it.each([
    'workflow_dispatch',
    '[workflow_call, workflow_dispatch]',
    '{workflow_dispatch: {inputs: {}}, workflow_call: {}}',
  ])('allows manual and reusable workflows (on: %s)', (on) => {
    const snapshot = fixture({ ...local, '.github/workflows/verify.yml': `on: ${on}\njobs: {}` });

    expect(checkRepository(snapshot).report.failed).toBe(false);
  });

  it.each([
    ['push', 'push'],
    ['[workflow_dispatch, pull_request]', 'pull_request'],
    ['{workflow_call: {}, schedule: [{cron: "0 0 * * *"}]}', 'schedule'],
  ])('flags each automatically triggered workflow (on: %s)', (on, trigger) => {
    const workflow = `on: ${on}\njobs: {}`;
    const snapshot = fixture({
      ...local,
      '.github/workflows/verify.yml': workflow,
      '.github/workflows/other.yaml': workflow,
      'docs/workflows/example.yml': workflow,
    });

    expect(checkRepository(snapshot).report.findings).toEqual(
      ['.github/workflows/other.yaml', '.github/workflows/verify.yml'].map((path) =>
        expect.objectContaining({
          rule: 'automation/ci-steps',
          path,
          message: expect.stringContaining(`Remove these triggers: ${trigger}.`),
        }),
      ),
    );
  });

  it('follows shell scripts in CI and in hooks, including cycles', () => {
    const scripts = {
      'tools/verify.sh': './tools/targets.sh\npnpm exec stack-check',
      'tools/targets.sh': 'sh tools/../tools/verify.sh\npnpm nx affected -t lint typecheck \\\n test build',
      '.husky/pre-commit': 'run_hook sh tools/staged.sh',
      'tools/staged.sh': 'pnpm exec lint-staged',
    };

    expect(
      checkRepository(fixture({ ...scripts, '.github/workflows/verify.yml': ciWorkflow('sh tools/verify.sh static') }))
        .report.failed,
    ).toBe(false);
    expect(
      checkRepository(fixture({ ...local, ...scripts, '.husky/pre-push': 'run_hook "./tools/verify.sh" local' })).report
        .failed,
    ).toBe(false);
  });

  it('ignores commented commands and cannot follow missing or external scripts', () => {
    const snapshot = fixture({
      ...local,
      '.husky/pre-push': [
        '# sh tools/verify.sh',
        'echo ready # ; sh tools/verify.sh',
        'echo "see # checks; ./tools/verify.sh"',
        'sh tools/missing.sh',
        'sh /tools/verify.sh',
        'sh ../tools/verify.sh',
        'sh ..',
        'pnpm exec stack-check',
      ].join('\n'),
      'tools/verify.sh': hookChecks,
    });

    expect(checkRepository(snapshot).report.findings).toEqual([
      expect.objectContaining({
        path: '.husky/pre-push',
        message: 'Run these checks from .husky/pre-push: Nx lint, Nx typecheck, Nx test, Nx build.',
      }),
    ]);
  });

  it('ignores swallowed checks and scripts in local mode', () => {
    const snapshot = fixture({
      ...local,
      '.husky/pre-push': 'run_hook sh tools/checks.sh || true; pnpm exec stack-check\nsh tools/other.sh',
      'tools/checks.sh': 'pnpm nx affected -t lint typecheck',
      'tools/other.sh': 'pnpm nx affected -t test build||echo failed',
      '.husky/pre-commit': 'run_hook lint-staged || true',
    });

    expect(checkRepository(snapshot).report.findings).toEqual([
      expect.objectContaining({
        path: '.husky/pre-push',
        message: 'Run these checks from .husky/pre-push: Nx lint, Nx typecheck, Nx test, Nx build.',
      }),
      expect.objectContaining({ rule: 'automation/git-hooks', path: '.husky/pre-commit' }),
    ]);
  });
});

describe('baseline and exceptions', () => {
  it('accepts a current entry and rejects a stale entry', () => {
    const baseline = { 'stack-baseline.json': JSON.stringify([drift]) };

    expect(checkRepository(fixture({ ...worker, ...baseline })).report.findings).toEqual([
      expect.objectContaining({ ...drift, status: 'baseline' }),
    ]);
    const stale = checkRepository(fixture(baseline)).report;

    expect(stale.failed).toBe(true);
    expect(stale.problems).toEqual([expect.stringContaining('Remove it from stack-baseline.json')]);
  });

  it('compares entry identity with the baseline from the base commit', () => {
    const snapshot = fixture({ ...worker, 'stack-baseline.json': JSON.stringify([drift]) });

    expect(checkRepository(snapshot, 'check', [drift]).report.failed).toBe(false);
    expect(checkRepository(fixture(), 'check', [drift]).report.failed).toBe(false);
    expect(checkRepository(snapshot, 'check', []).report.problems).toEqual([expect.stringContaining('Baseline grew')]);
    expect(() => parseBaseline([drift, drift])).toThrow('Duplicate entries');
  });

  it('suppresses an exact path with an exception and rejects a stale one', () => {
    const edits = { 'stack.json': config({ exceptions: [exception] }) };

    expect(checkRepository(fixture({ ...worker, ...edits }), 'init').nextBaseline).toEqual([]);
    expect(checkRepository(fixture({ ...worker, ...edits })).report).toMatchObject({
      failed: false,
      findings: [{ ...drift, status: 'exception' }],
    });
    expect(checkRepository(fixture(edits)).report.problems).toEqual([expect.stringContaining('Stale exception')]);
  });

  it.each([
    [{ ...exception, reason: undefined }, 'reason'],
    [{ ...exception, reason: ' ' }, 'reason'],
    [{ ...exception, decision: 'see a ticket' }, 'decision'],
    [{ ...exception, paths: ['../outside'] }, 'paths'],
  ])('validates exception fields', (invalid, field) => {
    expect(() => checkRepository(fixture({ 'stack.json': config({ exceptions: [invalid] }) }))).toThrow(field);
  });

  it('rejects non-exceptable and unknown rules', () => {
    for (const rule of ['images/base-pin', 'layout/unknown']) {
      const snapshot = fixture({
        'stack.json': config({ exceptions: [{ ...exception, rule, paths: ['Dockerfile'] }] }),
      });

      expect(checkRepository(snapshot).report.problems).toEqual([expect.stringContaining('Invalid exception')]);
    }
  });
});
