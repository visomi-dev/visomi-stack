import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { inventory, nxProjects } from '../inventory';
import { suites } from '../map';

import { buildMap } from './build-map';
import { compare, readMap, summary, type Comparison } from './compare';
import { analyze } from './diff';
import { configFingerprint, git, revision, runtimeFingerprint, type CoverageMap } from './model';
import { prepareBuild } from './prepare-build';
import { seed, seeds } from './seed';

const usage = `VIS-152 local shadow pilot
  prepare-build
  build-map --capture DIR [--capture DIR] --output FILE.json.gz
  compare --base REF [--head REF] [--map FILE.json.gz] [--durations FILE.json] [--seed ID]
  replay --maps DIR [--head REF --count N | --commits REF,REF] [--durations FILE.json]
  seed list | apply ID | revert ID`;

const [command, ...args] = process.argv.slice(2);

function requireValue(value: string | undefined): string {
  if (!value) {
    throw new Error('required_option_missing');
  }

  return value;
}

function optionalMap(file: string | undefined): { map?: CoverageMap; fallback: string[] } {
  if (!file) {
    return { fallback: [] };
  }

  try {
    return { map: readMap(file), fallback: [] };
  } catch {
    return { fallback: ['unreadable-map'] };
  }
}

function options() {
  return parseArgs({
    args,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      map: { type: 'string' },
      maps: { type: 'string' },
      capture: { type: 'string', multiple: true },
      output: { type: 'string' },
      durations: { type: 'string' },
      count: { type: 'string' },
      commits: { type: 'string' },
      seed: { type: 'string' },
    },
  }).values;
}
type Options = ReturnType<typeof options>;

function runSeed(): void {
  const [operation, id] = args;

  if (operation === 'list' && args.length === 1) {
    console.log(JSON.stringify(seeds, null, 2));

    return;
  }

  if ((operation === 'apply' || operation === 'revert') && id && args.length === 2) {
    const { file, name, spec } = seed(id, operation);

    console.log(JSON.stringify({ operation, file, name, spec }));

    return;
  }

  throw new Error('invalid_seed_command');
}

function writeMap(values: Options): void {
  if (!values.capture?.length || !values.output?.endsWith('.json.gz')) {
    throw new Error('capture_and_gzip_output_required');
  }

  const map = buildMap(values.capture, values.output);

  console.log(
    JSON.stringify(
      {
        baseSha: map.baseSha,
        specs: Object.keys(map.specs).length,
        functions: map.functions.length,
        shared: map.shared.length,
        incomplete: map.incomplete,
      },
      null,
      2,
    ),
  );
}

function createReport(values: Options) {
  const durations = values.durations
    ? (JSON.parse(readFileSync(values.durations, 'utf8')) as Record<string, number>)
    : undefined;
  const current = revision('HEAD');
  const inventories = new Map<(typeof suites)[number], ReturnType<typeof inventory>>();

  return function report(
    base: string,
    head: string,
    map?: CoverageMap,
    reasons: string[] = [],
    overlay?: { file: string; text: string },
  ): Comparison {
    const diff = analyze(base, head, overlay);
    const affected = diff.files.length
      ? nxProjects(
          overlay
            ? ['--affected', `--files=${diff.files.join(',')}`]
            : ['--affected', `--base=${base}`, `--head=${head}`],
        )
      : [];

    if (
      head !== current &&
      git(
        'diff',
        '--name-only',
        '-z',
        head,
        current,
        '--',
        ...suites.map(({ root, testDir }) => `${root}/${testDir}`),
        ...suites.map(({ root }) => `${root}/playwright.config.mts`),
      )
    ) {
      reasons = [...reasons, 'historical-inventory-differs'];
    }

    const eligible = suites
      .filter(({ project }) => affected.includes(project))
      .map((suite) => {
        const saved = inventories.get(suite) ?? inventory(suite);

        inventories.set(suite, saved);

        return saved;
      });
    const config = configFingerprint(base);

    if (config !== configFingerprint(head)) {
      reasons = [...reasons, 'build-or-runner-config-changed'];
    }

    return compare({
      diff,
      inventories: eligible,
      base,
      head,
      config,
      runtime: runtimeFingerprint(),
      map,
      durations,
      extraFallback: reasons,
    });
  };
}

function compareRefs(values: Options): void {
  const head = revision(values.head ?? 'HEAD');
  const current = revision('HEAD');

  const requestedBase = revision(requireValue(values.base));
  let base = requestedBase;

  try {
    base = git('merge-base', requestedBase, head).trim();
  } catch {
    // An explicit range across unrelated trees can still be inspected.
  }

  if (values.seed && (base !== current || head !== current)) {
    throw new Error('seed_compare_requires_head_baseline');
  }

  const { map, fallback } = optionalMap(values.map);
  const result = createReport(values)(
    base,
    head,
    map,
    fallback,
    values.seed ? seed(values.seed, 'compare') : undefined,
  );

  console.log(JSON.stringify(result, null, 2));
  console.error(summary(result));
}

function completeSpecs(map: CoverageMap): number {
  return Object.keys(map.specs).filter((id) => !map.incomplete[id]?.length).length;
}

function loadMaps(directory: string): Map<string, CoverageMap> {
  const maps = new Map<string, CoverageMap>();

  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith('.json.gz'))
    .sort()) {
    const { map } = optionalMap(join(directory, file));

    if (map) {
      const previous = maps.get(map.baseSha);

      if (!previous || completeSpecs(map) > completeSpecs(previous)) {
        maps.set(map.baseSha, map);
      }
    }
  }

  return maps;
}

function replayCommits(values: Options): void {
  const head = revision(values.head ?? 'HEAD');
  const report = createReport(values);
  const maps = loadMaps(requireValue(values.maps));
  const count = Number(values.count ?? '30');

  if (!Number.isInteger(count) || count < 1 || count > 100 || (values.commits && values.count)) {
    throw new Error('replay_requires_1_to_100_commits');
  }

  const commits =
    values.commits?.split(',').map(revision) ??
    git('rev-list', '--first-parent', `--max-count=${count}`, head).trim().split('\n');

  if (commits.length > 100) {
    throw new Error('replay_requires_1_to_100_commits');
  }

  const results = commits.map((commit) => {
    const parent = git('rev-list', '--parents', '-n', '1', commit).trim().split(' ')[1];

    if (!parent) {
      return { commit, skipped: 'root-commit' as const };
    }

    const candidates = git('rev-list', '--first-parent', '--max-count=500', parent).trim().split('\n');
    const distance = candidates.findIndex((candidate) => maps.has(candidate));

    return {
      commit,
      mapDistance: distance === -1 ? null : distance,
      ...report(parent, commit, maps.get(candidates[distance])),
    };
  });

  console.log(JSON.stringify(results, null, 2));
  console.error('commit    map age    Phase 1    function    observed    fallback');
  for (const result of results) {
    if ('skipped' in result) {
      console.error(`${result.commit.slice(0, 8)}  root commit`);
      continue;
    }

    const total = (kind: 'phase1' | 'functionLevel' | 'observed') =>
      result.rows.reduce((sum, row) => sum + row[kind].length, 0);
    const reasons = [...new Set(result.rows.flatMap(({ fallback }) => fallback))].join(', ');

    console.error(
      `${result.commit.slice(0, 8)}  ${String(result.mapDistance ?? '-').padStart(7)}  ${String(total('phase1')).padStart(9)}  ${String(total('functionLevel')).padStart(10)}  ${String(total('observed')).padStart(10)}    ${reasons}`,
    );
  }
}

function main(): void {
  switch (command) {
    case undefined:
    case 'help':
    case '-h':
    case '--help':
      console.log(usage);
      break;
    case 'seed':
      runSeed();
      break;
    case 'prepare-build':
      prepareBuild();
      break;
    case 'build-map':
      writeMap(options());
      break;
    case 'compare':
      compareRefs(options());
      break;
    case 'replay':
      replayCommits(options());
      break;
    default:
      throw new Error('unknown_pilot_command');
  }
}

try {
  main();
} catch (error) {
  const code = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'pilot_command_failed';

  console.error(code);
  process.exitCode = 1;
}
