import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('the branding CLI accepts a full SHA-256 Git commit ID', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'visomi-brand-'));

  t.after(() => rm(cwd, { recursive: true, force: true }));

  const script = join(cwd, 'tools/branding/check.mjs');

  await mkdir(join(cwd, 'tools/branding'), { recursive: true });

  await copyFile(new URL('../branding/check.mjs', import.meta.url), script);

  await cp(new URL('../../assets/brand', import.meta.url), join(cwd, 'assets/brand'), { recursive: true });

  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const options = { cwd, env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' };

  execFileSync('git', ['init', '--quiet', '--template=', '--object-format=sha256'], options);
  execFileSync('git', ['add', 'assets/brand'], options);
  execFileSync(
    'git',
    ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '-m', 'Brand assets'],
    options,
  );

  const base = execFileSync('git', ['rev-parse', 'HEAD'], options).trim();

  assert.match(base, /^[a-f0-9]{64}$/u);
  execFileSync(process.execPath, [script], { ...options, env: { ...options.env, NX_BASE: base } });
});
