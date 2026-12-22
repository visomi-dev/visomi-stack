import { parse } from 'yaml';
import { z } from 'zod';

import type { Snapshot } from '../snapshot';

const ciTargets = ['lint', 'typecheck', 'test', 'build', 'stack-check'];
const workflowPath = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

const enabled = z.union([z.string(), z.boolean()]).optional();
const workflow = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      if: enabled,
      steps: z.array(z.object({ if: enabled, run: z.string().optional() })).optional(),
    }),
  ),
});

function commands(script: string): string[] {
  return script
    .replaceAll(/\\\r?\n/gu, ' ')
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^(?:pnpm(?:\s+(?:exec|run))?|npx|run_hook)\s+/u, ''));
}

function nxTargets(command: string, affectedOnly = false): string[] {
  const batch = /^nx\s+(affected|run-many|"?\$\{?NX_TASK_COMMAND\}?"?)\s+/u.exec(command);

  if (batch && (!affectedOnly || batch[1] === 'affected')) {
    const selection = /(?:^|\s)(?:-t|--targets?)(?:=|\s+)([\w, -]+?)(?=\s+-|\s+[;&|]|$)/u.exec(command);

    return selection?.[1].trim().split(/[\s,]+/u) ?? [];
  }

  if (affectedOnly) {
    return [];
  }

  const projectTarget = /^nx\s+(?:run\s+)?[\w@./-]+:([\w-]+)(?:[:\s]|$)/u.exec(command);
  const direct = /^nx\s+([\w-]+)\s+[\w@./-]+/u.exec(command);

  return [projectTarget?.[1] ?? direct?.[1] ?? ''];
}

function isStackCheck(command: string): boolean {
  const [invocation] = command.split(/[;&|]|\s#/u, 1);

  return /^stack-check(?:\s|$)/u.test(invocation) && !/\s["']?--(?:help|version)["']?(?=\s|$)/u.test(invocation);
}

function isEnabled(condition: string | boolean | undefined) {
  return condition !== false && !/^\s*(?:\$\{\{\s*)?false(?:\s*\}\})?\s*$/iu.test(String(condition));
}

function workflowCommands(source: string, path: string): string[] {
  try {
    const { jobs } = workflow.parse(parse(source));

    return Object.values(jobs)
      .filter((job) => isEnabled(job.if))
      .flatMap((job) =>
        (job.steps ?? []).filter((step) => isEnabled(step.if)).flatMap((step) => commands(step.run ?? '')),
      );
  } catch {
    throw new Error(`${path} is not a valid workflow.`);
  }
}

export function ciSteps(snapshot: Snapshot) {
  const invoked = new Set(
    snapshot.files
      .filter((file) => workflowPath.test(file))
      .flatMap((file) => workflowCommands(snapshot.read(file) ?? '', file))
      .flatMap((command) => (isStackCheck(command) ? ['stack-check'] : nxTargets(command))),
  );
  const missing = ciTargets
    .filter((target) => !invoked.has(target))
    .map((target) => (target === 'stack-check' ? 'stack-check (CLI or Nx target)' : `Nx ${target}`));

  return missing.length === 0
    ? []
    : [
        {
          path: '.github/workflows',
          message: `Run these checks in CI: ${missing.join(', ')}.`,
        },
      ];
}

export function gitHooks(snapshot: Snapshot) {
  const prePush = '.husky/pre-push';
  const steps = [
    { path: '.husky/pre-commit', command: /^lint-staged(?:\s|$)/u, description: 'lint-staged' },
    { path: '.husky/commit-msg', command: /^commitlint(?:\s|$)/u, description: 'commitlint' },
  ];

  const findings = steps
    .filter(({ path, command }) => commands(snapshot.read(path) ?? '').every((line) => !command.test(line)))
    .map(({ path, description }) => ({ path, message: `Run ${description} from this hook.` }));
  const targets = new Set(commands(snapshot.read(prePush) ?? '').flatMap((line) => nxTargets(line, true)));

  if (!targets.has('lint') || !targets.has('typecheck')) {
    findings.push({ path: prePush, message: 'Run Nx affected lint and typecheck from this hook.' });
  }

  return findings;
}
