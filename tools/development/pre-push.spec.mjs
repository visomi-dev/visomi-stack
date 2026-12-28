import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, open, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

async function fixture(t, format = 'sha1') {
  const root = await mkdtemp(join(tmpdir(), 'visomi-pre-push-'));
  const cwd = join(root, 'work');
  const hooks = join(root, 'hooks');
  const origin = join(root, 'origin.git');
  const env = {
    PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
  };
  const options = { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  const git = (...args) => execFileSync('git', args, options).trim();
  const pushFrom = (directory, ...refs) =>
    spawnSync('git', ['push', 'origin', ...refs], { ...options, cwd: directory });
  const push = (...refs) => pushFrom(cwd, ...refs);
  const config = join(cwd, 'stack.json');

  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(cwd, '.husky'), { recursive: true });

  await mkdir(join(cwd, 'tools/checks'), { recursive: true });

  await mkdir(join(root, 'bin'));

  await mkdir(hooks);

  for (const file of ['pre-push', 'node.sh']) {
    await copyFile(new URL(`../../.husky/${file}`, import.meta.url), join(cwd, '.husky', file));
  }

  await symlink(process.execPath, join(root, 'bin/node'));

  await writeFile(join(root, 'bin/pnpm'), '#!/bin/sh\nset -eu\necho pnpm\n[ "$1" = exec ]\nshift\nexec "$@"\n', {
    mode: 0o755,
  });

  await writeFile(join(hooks, 'pre-push'), '#!/bin/sh\nexec sh .husky/pre-push "$@"\n', { mode: 0o755 });

  await writeFile(config, '{"checks":"local"}\n');

  await writeFile(
    join(cwd, 'tools/checks/verify.sh'),
    [
      'set -eu',
      'if read -r ref; then exit 99; fi',
      'if [ -n "${VERIFY_INIT_DIR:-}" ]; then',
      '  if [ "${GIT_DIR+x}" = x ]; then echo "GIT_DIR reached verification" >&2; exit 98; fi',
      '  git -C "$VERIFY_INIT_DIR" init --quiet --template=',
      'fi',
      'printf "%s %s %s %s\\n" "$1" "$NX_BASE" "$NX_HEAD" "$NX_DAEMON"',
      'exit "${VERIFY_STATUS:-0}"',
    ].join('\n'),
  );

  git('init', '--quiet', '--template=', '--initial-branch=main', `--object-format=${format}`);
  git('init', '--quiet', '--template=', '--bare', `--object-format=${format}`, origin);
  git('remote', 'add', 'origin', origin);
  git('add', '.');
  git('commit', '--quiet', '-m', 'Common ancestor');

  const mergeBase = git('rev-parse', 'HEAD');

  git('commit', '--quiet', '--allow-empty', '-m', 'Upstream advance');
  git('push', 'origin', 'main');
  git('switch', '--quiet', '-c', 'topic', mergeBase);
  git('commit', '--quiet', '--allow-empty', '-m', 'Remote branch tip');
  git('push', 'origin', 'HEAD:refs/heads/feature');

  const remote = git('rev-parse', 'HEAD');

  git('commit', '--quiet', '--allow-empty', '-m', 'Unpublished commit');
  git('commit', '--quiet', '--allow-empty', '-m', 'Current commit');
  git('config', 'core.hooksPath', hooks);

  return {
    root,
    cwd,
    hooks,
    env,
    config,
    git,
    push,
    pushFrom,
    options,
    mergeBase,
    remote,
    head: git('rev-parse', 'HEAD'),
  };
}

for (const format of ['sha1', 'sha256']) {
  test(`pre-push in a ${format} repository`, async (t) => {
    const { root, options, head, remote, mergeBase } = await fixture(t, format);
    const zero = '0'.repeat(head.length);
    const created = `refs/heads/topic ${head} refs/heads/new ${zero}\n`;
    const updated = `refs/heads/topic ${head} refs/heads/feature ${remote}\n`;
    const deleted = `(delete) ${zero} refs/heads/old ${remote}\n`;
    const missing = `refs/heads/topic ${head} refs/heads/feature ${'a'.repeat(head.length)}\n`;
    const createCheck = `pnpm\nlocal ${mergeBase} ${head} false\n`;
    const updateCheck = `pnpm\nlocal ${remote} ${head} false\n`;

    async function runHook(refs) {
      const path = join(root, 'refs');

      await writeFile(path, refs);

      const input = await open(path, 'r');

      try {
        return execFileSync('sh', ['.husky/pre-push'], { ...options, stdio: [input.fd, 'pipe', 'pipe'] });
      } finally {
        await input.close();
      }
    }

    await t.test('bases a new branch on its merge-base with origin/main', async () => {
      const output = await runHook(created);

      assert.equal(output, createCheck);
    });

    await t.test('bases an update on the remote commit', async () => {
      const output = await runHook(updated);

      assert.equal(output, updateCheck);
    });

    await t.test('uses the merge base when the remote commit is missing locally', async () => {
      const output = await runHook(missing);

      assert.equal(output, createCheck);
    });

    await t.test('skips a deleted branch', async () => {
      const output = await runHook(deleted);

      assert.equal(output, '');
    });

    await t.test('reads every ref from stdin', async () => {
      const output = await runHook(created + deleted + updated);

      assert.equal(output, createCheck + updateCheck);
    });
  });
}

for (const checks of ['{}', '{"checks":"github"}']) {
  test(`skips verification in GitHub mode (${checks})`, async (t) => {
    const { config, push } = await fixture(t);

    await writeFile(config, checks);

    const result = push('HEAD~1:refs/heads/new');

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  });
}

test('checks each pushed ref with its own base', async (t) => {
  const { push, head, remote, mergeBase } = await fixture(t);
  const result = push('HEAD:refs/heads/feature', 'HEAD:refs/heads/new');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    result.stdout.trim().split('\n').sort(),
    [`local ${remote} ${head} false`, `local ${mergeBase} ${head} false`, 'pnpm', 'pnpm'].sort(),
  );
});

test('blocks a push when verification fails', async (t) => {
  const { env, git, push } = await fixture(t);

  env.VERIFY_STATUS = '42';

  const result = push('HEAD:refs/heads/new');

  assert.equal(result.status, 1);
  assert.match(result.stdout, /local /u);
  assert.equal(git('ls-remote', '--heads', 'origin', 'new'), '');
});

for (const ref of [':refs/heads/feature', 'origin/feature:refs/heads/new']) {
  test(`skips verification for ${ref}`, async (t) => {
    const { cwd, push } = await fixture(t);

    await writeFile(join(cwd, 'untracked'), 'dirty');

    const result = push(ref);

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  });
}

test('blocks an unpublished commit that is not checked out', async (t) => {
  const { push } = await fixture(t);
  const result = push('HEAD~1:refs/heads/new');

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Check out the commit being pushed/u);
  assert.equal(result.stdout, '');
});

for (const state of ['untracked', 'unstaged', 'staged']) {
  test(`blocks ${state} changes`, async (t) => {
    const { cwd, config, git, push } = await fixture(t);
    const file = state === 'untracked' ? join(cwd, 'untracked') : config;

    await writeFile(file, '{"checks":"local","edit":true}');

    if (state === 'staged') {
      git('add', file);
    }

    const result = push('HEAD:refs/heads/new');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /dirty working tree/u);
    assert.equal(result.stdout, '');
  });
}

for (const value of [undefined, '{', '{"checks":null}', '{"checks":"ci"}']) {
  test(`fails closed on invalid config (${value})`, async (t) => {
    const { config, push } = await fixture(t);

    if (value === undefined) {
      await rm(config);
    } else {
      await writeFile(config, value);
    }

    const result = push('HEAD:refs/heads/new');

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Cannot read the check location/u);
    assert.equal(result.stdout, '');
  });
}

test('local checks from a linked worktree can initialize a separate repository', async (t) => {
  const { root, hooks, env, git, pushFrom, head, mergeBase } = await fixture(t);
  const linked = join(root, 'linked');
  const independent = join(root, 'independent');

  git('worktree', 'add', '--quiet', '-b', 'linked', linked);

  await mkdir(independent);

  await writeFile(
    join(hooks, 'pre-push'),
    '#!/bin/sh\nset -eu\n: "${GIT_DIR:?Expected GIT_DIR from the linked worktree}"\nexec sh .husky/pre-push "$@"\n',
  );

  env.VERIFY_INIT_DIR = independent;

  const result = pushFrom(linked, 'HEAD:refs/heads/new');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `pnpm\nlocal ${mergeBase} ${head} false\n`);

  const gitDir = await realpath(join(independent, '.git'));

  assert.equal(git('-C', independent, 'rev-parse', '--absolute-git-dir'), gitDir);
});
