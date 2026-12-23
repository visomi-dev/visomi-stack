import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

for (const format of ['sha1', 'sha256']) {
  test(`pre-push in a ${format} repository`, async (t) => {
    const cwd = await mkdtemp(join(tmpdir(), 'visomi-pre-push-'));

    t.after(() => rm(cwd, { recursive: true, force: true }));

    await copyFile(new URL('../../.husky/pre-push', import.meta.url), join(cwd, 'pre-push'));

    await writeFile(join(cwd, 'node.sh'), 'run_hook() { cat; printf "%s\\n" "$*"; }\n');

    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
    const options = {
      cwd,
      env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
    };
    const git = (...args) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
        options,
      ).trim();

    git('init', '--quiet', '--template=', '--initial-branch=main', `--object-format=${format}`);
    git('commit', '--quiet', '--allow-empty', '-m', 'Common ancestor');

    const mergeBase = git('rev-parse', 'HEAD');

    git('commit', '--quiet', '--allow-empty', '-m', 'Upstream advance');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('switch', '--quiet', '-c', 'topic', mergeBase);
    git('commit', '--quiet', '--allow-empty', '-m', 'Remote branch tip');

    const remote = git('rev-parse', 'HEAD');

    git('commit', '--quiet', '--allow-empty', '-m', 'Local branch tip');

    const local = git('rev-parse', 'HEAD');
    const zero = '0'.repeat(local.length);
    const created = `refs/heads/topic ${local} refs/heads/new ${zero}\n`;
    const updated = `refs/heads/topic ${local} refs/heads/topic ${remote}\n`;
    const deleted = `(delete) ${zero} refs/heads/old ${remote}\n`;
    const createCheck = `nx affected -t lint typecheck --base=${mergeBase} --head=${local} --nxBail\n`;
    const updateCheck = `nx affected -t lint typecheck --base=${remote} --head=${local} --nxBail\n`;
    const runHook = (input) => execFileSync('sh', ['./pre-push'], { ...options, input });

    await t.test('bases a new branch on its merge-base with origin/main', () => {
      assert.equal(runHook(created), createCheck);
    });

    await t.test('bases an update on the remote commit', () => {
      assert.equal(runHook(updated), updateCheck);
    });

    await t.test('skips a deleted branch', () => {
      assert.equal(runHook(deleted), '');
    });

    await t.test('reads every ref from stdin', () => {
      assert.equal(runHook(created + deleted + updated), createCheck + updateCheck);
    });
  });
}
