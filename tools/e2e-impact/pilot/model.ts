import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

import { workspaceRoot } from '@nx/devkit';

export const root = workspaceRoot;
export const schema = 1;
export const environment = 'VISOMI_E2E_COVERAGE';
export const authProject = 'auth-chromium';

export const roles = {
  [authProject]: ['harness', 'auth-gateway'],
  'angular-chromium': ['standalone'],
  'gateway-angular-chromium': ['foundation-gateway'],
  'astro-express-chromium': ['site-gateway'],
} as const;

export type Role = (typeof roles)[keyof typeof roles][number];
export type Span = [start: number, end: number];
export type Range = { startOffset: number; endOffset: number; count: number };
export type Script = { artifact: string; scriptHash: string; mapHash: string | null; functions: Range[][] };
export const captureIssues = [
  'browser-coverage',
  'popup-start',
  'worker-coverage',
  'renderer-change',
  'server-coverage',
] as const;
export type CaptureIssue = (typeof captureIssues)[number];
export type Raw = {
  schema: number;
  spec: string | null;
  source: 'browser' | 'server';
  scripts: Script[];
  issues: CaptureIssue[];
};
export type Manifest = {
  schema: number;
  baseSha: string;
  fingerprints: { config: string; runtime: string };
  passed: boolean;
  specs: Record<string, { expected: number; passed: number; attempts: number; durationMs: number }>;
};

export type Identity = { file: string; name: string; kind: string };
export type FunctionRecord = Identity & { span: Span };
export type CoverageMap = {
  schema: number;
  baseSha: string;
  fingerprints: Manifest['fingerprints'] & { artifacts: string };
  functions: FunctionRecord[];
  shared: number[];
  specs: Record<string, number[]>;
  incomplete: Record<string, string[]>;
  specTests: Record<string, number>;
};

export const digest = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
export const specId = (project: string, file: string): string => `${project}:${file}`;
export const identity = ({ file, name, kind }: Identity): string => JSON.stringify([file, name, kind]);

export function git(...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export const revision = (ref: string): string =>
  git('rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();

export function repoFile(file: string): string | undefined {
  const path = relative(root, file);

  return path && !path.startsWith('../') && !isAbsolute(path) ? path : undefined;
}

export function safeSpec(id: string): boolean {
  return /^[a-z][a-z0-9-]*:apps\/web\/(?:app-e2e\/(?:auth|src)|(?:site|api|gateway)\/e2e)\/(?:[\w-]+\/)*[\w.-]+\.spec\.ts$/.test(
    id,
  );
}

export function safeArtifact(file: string): boolean {
  return (
    /^dist\/apps\/web\/(?:app\/(?:browser|server)|api|gateway|site\/(?:client|server))\/(?:[\w.-]+\/)*[\w.-]+\.[cm]?js$/.test(
      file,
    ) && file.split('/').every((part) => !(part === '.' || part === '..'))
  );
}

const configs = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'nx.json',
  'tsconfig.base.json',
  '.node-version',
  '.postcssrc.json',
  'styles.base.css',
  'apps/web/app/project.json',
  'apps/web/app/standalone.config.ts',
  'apps/web/api/rolldown.config.ts',
  'apps/web/gateway/rolldown.config.ts',
  'apps/web/site/astro.config.mjs',
  'apps/web/app-e2e/project.json',
  'apps/web/app-e2e/playwright.config.mts',
  'apps/web/site/playwright.config.mts',
  'apps/web/app-e2e/auth/support',
  'libs/development/testing',
  'compose.yaml',
  'compose.test.yaml',
];

export function configFingerprint(sha: string): string {
  return digest(git('ls-tree', '-r', sha, '--', ...configs));
}

export function runtimeFingerprint(): string {
  return digest(JSON.stringify([process.version, process.platform, process.arch]));
}

export function baseline(): string {
  const sha = revision('HEAD');
  // The pilot can live in an uncommitted tooling overlay. Runtime source and build inputs must match HEAD.
  const changed = git(
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    'apps',
    'libs',
    'assets',
    ...configs,
    ':(exclude)apps/web/app-e2e/playwright.config.mts',
    ':(exclude)apps/web/site/playwright.config.mts',
    ':(exclude)apps/web/app-e2e/auth/support/fixtures.ts',
    ':(exclude)apps/web/app-e2e/auth/support/serve.ts',
    ':(exclude)apps/web/app-e2e/src/server-boundaries.spec.ts',
    ':(exclude)apps/web/site/e2e/website.spec.ts',
  );

  if (changed) {
    throw new Error('capture_requires_clean_runtime');
  }

  return sha;
}

export function coveragePath(directory: string): string {
  const path = resolve(root, directory);
  const parent = join(root, 'tmp/e2e-impact');

  if (!relative(parent, path) || !path.startsWith(`${parent}/`)) {
    throw new Error('coverage_directory_must_be_under_tmp_e2e_impact');
  }

  return path;
}

export function captureDirectory(directory: string, create = true): string {
  const path = coveragePath(directory);

  if (create) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }

  if (realpathSync(path) !== path || (statSync(path).mode & 0o077) !== 0) {
    throw new Error('coverage_directory_must_be_private');
  }

  return path;
}

export function writeJson(file: string, value: Raw | Manifest): void {
  writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
}
