import { posix } from 'node:path';

import { parse } from 'yaml';
import { z } from 'zod';

import type { Snapshot } from '../snapshot';
import type { StackConfig } from '../spec/config';

const ciTargets = ['lint', 'typecheck', 'test', 'build', 'stack-check'];
const prePush = '.husky/pre-push';
const workflowPath = /^\.github\/workflows\/[^/]+\.ya?ml$/u;

const enabled = z.union([z.string(), z.boolean()]).optional();
const workflow = z.object({
  on: z.union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())]).optional(),
  jobs: z.record(
    z.string(),
    z.object({
      if: enabled,
      steps: z.array(z.object({ if: enabled, run: z.string().optional() })).optional(),
    }),
  ),
});

function commands(script: string, local: boolean): string[] {
  const source = `${script.replaceAll(/\\\r?\n/gu, ' ')}\n`;
  // Match quotes and escapes before looking for separators or comments.
  const tokens =
    /"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[^\r\n]|(?<comment>(?<![^\s;&|])#[^\r\n]*)|(?<operator>&&|\|\||[;&|\r\n])/gu;
  const result: string[] = [];
  let start = 0;
  let list: string[] = [];
  let hasFallback = false;

  for (const { 0: token, index, groups } of source.matchAll(tokens)) {
    if (!groups?.['comment'] && !groups?.['operator']) {
      continue;
    }

    const command = source
      .slice(start, index)
      .trim()
      .replace(/^(?:(?:pnpm(?:\s+(?:exec|run))?|npx|run_hook|exec)\s+)+/u, '');

    start = index + token.length;

    if (command) {
      list.push(command);
    }

    hasFallback ||= token === '||';

    if (groups?.['comment'] || /^[;\r\n&]$/u.test(token)) {
      if (!local || !hasFallback) {
        result.push(...list);
      }

      list = [];
      hasFallback = false;
    }
  }

  return result;
}

function scriptPath(command: string): string | undefined {
  const shell = /^(?:sh|bash|dash)(?:\s+-[\w-]+)*\s+/u.exec(command);
  const name = /^(?:"([\w./ -]+)"|'([\w./ -]+)'|([\w./-]+))(?=[\s<>]|$)/u.exec(command.slice(shell?.[0].length ?? 0));
  const path = name?.[1] ?? name?.[2] ?? name?.[3];

  if (path && (shell || path.includes('/'))) {
    const normalized = posix.normalize(path);

    if (!normalized.startsWith('/') && normalized !== '..' && !normalized.startsWith('../')) {
      return normalized;
    }
  }

  return undefined;
}

function followedCommands(snapshot: Snapshot, scripts: string[], local: boolean): string[] {
  const visited = new Set<string>();

  function follow(command: string): string[] {
    const path = scriptPath(command);

    if (path === undefined || visited.has(path)) {
      return [command];
    }

    visited.add(path);

    return [command, ...commands(snapshot.read(path) ?? '', local).flatMap(follow)];
  }

  return scripts.flatMap((script) => commands(script, local).flatMap(follow));
}

function nxTargets(command: string): string[] {
  const batch = /^nx\s+(?:affected|run-many|"?\$\{?NX_TASK_COMMAND\}?"?)\s+/u.test(command);

  if (batch) {
    const selection = /(?:^|\s)(?:-t|--targets?)(?:=|\s+)([\w, -]+?)(?=\s+[-<>]|$)/u.exec(command);

    return selection?.[1].trim().split(/[\s,]+/u) ?? [];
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

function readWorkflow(snapshot: Snapshot, path: string) {
  try {
    return workflow.parse(parse(snapshot.read(path) ?? ''));
  } catch {
    throw new Error(`${path} is not a valid workflow.`);
  }
}

function workflowScripts({ jobs }: z.infer<typeof workflow>): string[] {
  return Object.values(jobs)
    .filter((job) => isEnabled(job.if))
    .flatMap((job) => (job.steps ?? []).filter((step) => isEnabled(step.if)).map((step) => step.run ?? ''));
}

function automaticTriggers(on: z.infer<typeof workflow>['on']): string[] {
  const events = typeof on === 'string' ? [on] : on;
  const names = Array.isArray(events) ? events : Object.keys(events ?? {});

  return names.filter((event) => event !== 'workflow_dispatch' && event !== 'workflow_call');
}

export function ciSteps(snapshot: Snapshot, checks: StackConfig['checks']) {
  const workflows = snapshot.files.filter((file) => workflowPath.test(file));
  const local = checks === 'local';
  const scripts = local
    ? [snapshot.read(prePush) ?? '']
    : workflows.flatMap((path) => workflowScripts(readWorkflow(snapshot, path)));
  const invoked = new Set(
    followedCommands(snapshot, scripts, local).flatMap((command) =>
      isStackCheck(command) ? ['stack-check'] : nxTargets(command),
    ),
  );
  const missing = ciTargets
    .filter((target) => !invoked.has(target))
    .map((target) => (target === 'stack-check' ? 'stack-check (CLI or Nx target)' : `Nx ${target}`));
  const location = local ? 'from .husky/pre-push' : 'in CI';
  const findings = missing.length
    ? [
        {
          path: local ? prePush : '.github/workflows',
          message: `Run these checks ${location}: ${missing.join(', ')}.`,
        },
      ]
    : [];

  if (local) {
    for (const path of workflows) {
      const automatic = automaticTriggers(readWorkflow(snapshot, path).on);

      if (automatic.length > 0) {
        findings.push({
          path,
          message: `Use only workflow_dispatch and workflow_call with local checks. Remove these triggers: ${automatic.join(', ')}.`,
        });
      }
    }
  }

  return findings;
}

export function gitHooks(snapshot: Snapshot, checks: StackConfig['checks']) {
  const steps = [
    { path: '.husky/pre-commit', command: /^lint-staged(?:\s|$)/u, description: 'lint-staged' },
    { path: '.husky/commit-msg', command: /^commitlint(?:\s|$)/u, description: 'commitlint' },
  ];

  const findings = steps
    .filter(({ path, command }) =>
      followedCommands(snapshot, [snapshot.read(path) ?? ''], checks === 'local').every((line) => !command.test(line)),
    )
    .map(({ path, description }) => ({ path, message: `Run ${description} from this hook.` }));

  if (checks === 'github') {
    const targets = new Set(
      followedCommands(snapshot, [snapshot.read(prePush) ?? ''], false)
        .filter((line) => /^nx\s+affected\s+/u.test(line))
        .flatMap(nxTargets),
    );

    if (!targets.has('lint') || !targets.has('typecheck')) {
      findings.push({ path: prePush, message: 'Run Nx affected lint and typecheck from this hook.' });
    }
  }

  return findings;
}
