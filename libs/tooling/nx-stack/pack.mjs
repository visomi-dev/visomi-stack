import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const project = import.meta.dirname;
const workspace = join(project, '../../..');
const build = join(workspace, 'dist/libs/tooling/nx-stack');
const release = `${build}-release`;
const documents = ['LICENSE', 'README.md', 'package.json', 'stack.schema.json'];
const compiled = [
  'chunks/config.mjs',
  'eslint.mjs',
  'index.mjs',
  'main.mjs',
  'types/index.d.ts',
  'types/spec/config.d.ts',
  'types/spec/spec.d.ts',
];

const temporary = mkdtempSync(join(tmpdir(), 'visomi-stack-pack-'));

try {
  const staging = join(temporary, 'package');

  mkdirSync(staging);
  for (const file of documents) {
    copyFileSync(join(project, file), join(staging, file));
  }

  for (const file of compiled) {
    const source = join(build, file);
    const destination = join(staging, file);
    const content = readFileSync(source, 'utf8');

    assert(!content.includes(workspace) && !content.includes('sourceMappingURL='), file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  }

  const bin = join(staging, 'main.mjs');

  assert.match(readFileSync(bin, 'utf8'), /^#!\/usr\/bin\/env node\n/u);
  chmodSync(bin, 0o755);

  const options = {
    cwd: temporary,
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env,
      NODE_PATH: '',
      npm_config_cache: join(temporary, 'cache'),
    },
  };
  const npm = (...args) => execFileSync('npm', args, options);
  const [packed] = JSON.parse(npm('pack', staging, '--offline', '--ignore-scripts', '--json'));
  const files = [...documents, ...compiled].sort();

  assert.equal(packed.name, '@visomi/stack');
  assert.equal(packed.filename, `visomi-stack-${packed.version}.tgz`);
  assert.deepEqual(packed.files.map(({ path }) => path).sort(), files);
  assert.deepEqual(packed.bundled, []);

  const tarball = join(temporary, packed.filename);

  // Use a different compiler from the CLI's runtime dependency.
  npm('install', '--ignore-scripts', '--no-audit', '--no-fund', tarball, 'typescript@5.9.3');
  verifyConsumer(options, packed.version);

  mkdirSync(release, { recursive: true });
  copyFileSync(tarball, join(release, packed.filename));
  console.log(`${packed.filename} (${packed.size} bytes)\n${files.join('\n')}`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}

function verifyConsumer(options, version) {
  const run = (command, ...args) => execFileSync(command, args, options);
  const write = (path, content) => {
    const file = join(options.cwd, path);

    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const api = `import { baselineSchema, spec, stackConfigSchema } from '@visomi/stack';`;

  write(
    'imports.mjs',
    `${api}
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import plugin from '@visomi/stack/eslint';
const schema = import.meta.resolve('@visomi/stack/stack.schema.json');
assert.equal(schema, new URL('./node_modules/@visomi/stack/stack.schema.json', import.meta.url).href);
assert.equal(JSON.parse(readFileSync(new URL(schema), 'utf8')).type, 'object');
const pkg = JSON.parse(readFileSync(new URL(import.meta.resolve('@visomi/stack/package.json')), 'utf8'));
assert.equal(spec.version, pkg.version);
assert.deepEqual(Object.keys(plugin), ['rules']);
assert.deepEqual(Object.keys(plugin.rules).sort(), ['max-logical-nesting', 'template-sibling-newlines']);
assert.deepEqual(baselineSchema.parse([]), []);
assert.equal(stackConfigSchema.shape.stack.parse(spec.version), spec.version);
console.log(JSON.stringify(spec.tools));
`,
  );
  const tools = JSON.parse(run('node', 'imports.mjs'));

  write(
    'types.mts',
    `${api}
const version: string = spec.version;
const profiles: ('web' | 'jobs' | 'cli' | 'game')[] = stackConfigSchema.shape.profiles.parse(['cli']);
const baseline: { rule: string; path: string }[] = baselineSchema.parse([]);
void [version, profiles, baseline];
`,
  );
  run('node', 'node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--module', 'NodeNext', 'types.mts');

  const bin = join(options.cwd, 'node_modules/.bin/stack-check');

  assert.match(run(bin, '--help'), /^Usage: stack-check/u);
  assert.equal(run(bin, '--version').trim(), version);

  const manifest = {
    packageManager: `pnpm@${tools.pnpm}`,
    engines: { node: tools.node },
    devDependencies: { nx: `${tools.nx}.0` },
  };
  const fixture = { ...options, cwd: join(options.cwd, 'fixture') };

  write('fixture/package.json', JSON.stringify(manifest));
  write(
    'fixture/stack.json',
    JSON.stringify({
      $schema: '../node_modules/@visomi/stack/stack.schema.json',
      stack: version,
      profiles: ['cli'],
      deployables: [],
      exceptions: [],
    }),
  );
  write('fixture/stack-baseline.json', '[]');
  write(
    'fixture/.github/workflows/ci.yml',
    JSON.stringify({
      jobs: { verify: { steps: [{ run: 'pnpm nx run-many -t lint typecheck test build\npnpm exec stack-check' }] } },
    }),
  );
  write('fixture/.husky/pre-commit', 'pnpm exec lint-staged');
  write('fixture/.husky/commit-msg', 'pnpm exec commitlint');
  write('fixture/.husky/pre-push', 'pnpm nx affected -t lint typecheck');
  execFileSync('git', ['init', '--quiet'], fixture);
  assert.match(execFileSync(bin, [], fixture), /Stack check passed/u);

  write('fixture/package.json', JSON.stringify({ ...manifest, packageManager: 'npm@11.15.0' }));
  const violation = spawnSync(bin, ['--json'], fixture);

  assert.equal(violation.status, 1, violation.stderr);
  const { findings, problems } = JSON.parse(violation.stdout);

  assert.deepEqual(problems, []);
  assert.deepEqual(
    findings.map(({ rule, path, status }) => ({ rule, path, status })),
    [{ rule: 'versions/package-manager', path: 'package.json', status: 'open' }],
  );
}
