import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { inspect, uniqueFunctions } from './ast';
import { sourceCode } from './diff';
import {
  baseline,
  captureDirectory,
  captureIssues,
  configFingerprint,
  digest,
  git,
  identity,
  repoFile,
  root,
  safeArtifact,
  safeSpec,
  schema,
  type CoverageMap,
  type FunctionRecord,
  type Manifest,
  type Raw,
} from './model';
import { lineStarts, points, remap, type Point } from './remap';

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

function sourceLookup() {
  const eligible = new Set(
    git('ls-files', '-z', '--', 'apps', 'libs')
      .split('\0')
      .filter(
        (file) =>
          /^(?:apps|libs)\/(?:[\w.@[\]-]+\/)*[\w.@[\]-]+\.(?:[cm]?[jt]sx?|html|astro)$/.test(file) &&
          !/(?:^|\/)(?:node_modules|e2e|app-e2e)\/|\.(?:spec|test|d)\.[cm]?[jt]sx?$/.test(file),
      ),
  );
  const source = new Map<string, { text: string; lines: number[]; functions: FunctionRecord[] }>();
  const verified = new Map<string, Set<string>>();
  const templates = new Map<string, FunctionRecord[]>();

  function load(file: string) {
    let info = source.get(file);

    if (!info) {
      const text = readFileSync(join(root, file), 'utf8');
      const parsed = sourceCode.test(file) ? inspect(file, text) : undefined;
      const functions: FunctionRecord[] = parsed ? [...uniqueFunctions(parsed.named).values()] : [];

      if (file.endsWith('.astro')) {
        functions.push({ file, kind: 'astro', name: 'default', span: [0, text.length] });
      }

      info = { text, lines: lineStarts(text), functions };
      source.set(file, info);
      for (const { template, owner } of parsed?.components ?? []) {
        const candidates = templates.get(template) ?? [];

        candidates.push(owner);
        templates.set(template, candidates);
      }
    }

    return info;
  }

  for (const file of git('grep', '-l', '-z', '-F', 'templateUrl:', '--', 'apps/web/app/src', 'libs').split('\0')) {
    if (eligible.has(file) && sourceCode.test(file)) {
      load(file);
    }
  }

  function lookup(point: Point): FunctionRecord | undefined {
    const resolved = repoFile(point.file);
    const file = resolved && eligible.has(resolved) ? resolved : point.angularFile;

    if (!file || !eligible.has(file)) {
      return;
    }

    const info = load(file);

    if (point.content !== undefined) {
      const checked = verified.get(file) ?? new Set<string>();

      if (!checked.has(point.content)) {
        if (point.content !== info.text) {
          throw new Error('source-content-mismatch');
        }

        checked.add(point.content);
        verified.set(file, checked);
      }
    }

    if (file.endsWith('.html')) {
      const owners = templates.get(file);

      return owners?.length === 1 ? owners[0] : undefined;
    }

    if (file.endsWith('.astro')) {
      return info.functions[0];
    }

    if (info.lines[point.line] === undefined) {
      return;
    }

    const offset = info.lines[point.line] + point.column;

    return info.functions.findLast(({ span }) => span[0] <= offset && offset < span[1]);
  }

  return lookup;
}

function artifactMappings() {
  const artifactHashes = new Set<string>();
  const decoded = new Map<string, Point[] | string>();

  function mappings(artifact: string, scriptHash: string, mapHash: string | null): Point[] | string {
    if (!safeArtifact(artifact)) {
      return 'unknown-artifact';
    }

    if (!mapHash) {
      return 'missing-sourcemap';
    }

    if (!scriptHash) {
      return 'artifact-content-mismatch';
    }

    const key = JSON.stringify([artifact, scriptHash, mapHash]);
    const cached = decoded.get(key);

    if (cached !== undefined) {
      return cached;
    }

    let result: Point[] | string;

    try {
      const file = join(root, artifact);
      const code = readFileSync(file);
      const map = readFileSync(`${file}.map`);

      result =
        digest(code) === scriptHash && digest(map) === mapHash
          ? points(code.toString('utf8'), map.toString('utf8'), file)
          : 'stale-artifact';

      if (typeof result !== 'string') {
        artifactHashes.add(key);
      }
    } catch {
      result = 'unreadable-artifact';
    }
    decoded.set(key, result);

    return result;
  }

  return { mappings, artifactHashes };
}

function recordHits(
  raw: Raw,
  lookup: ReturnType<typeof sourceLookup>,
  mappings: ReturnType<typeof artifactMappings>['mappings'],
  report: (reason: string) => void,
): FunctionRecord[] {
  raw.issues.forEach(report);

  return raw.scripts.flatMap((script) => {
    const map = mappings(script.artifact, script.scriptHash, script.mapHash);

    if (typeof map === 'string') {
      report(map);

      return [];
    }

    return remap(map, script.functions, (point) => {
      try {
        return lookup(point);
      } catch {
        report('source-content-mismatch');

        return undefined;
      }
    });
  });
}

function passedOnce(manifest: Manifest, counts: Manifest['specs'][string]): boolean {
  return (
    manifest.passed && counts.expected > 0 && counts.passed === counts.expected && counts.attempts === counts.expected
  );
}

function* readRun(input: string, baseSha: string, config: string, issue: (id: string, reason: string) => void) {
  const dir = captureDirectory(input);
  const manifest = readJson<Manifest>(join(dir, 'manifest.json'));

  if (manifest.schema !== schema || manifest.baseSha !== baseSha || manifest.fingerprints.config !== config) {
    throw new Error('capture_baseline_or_config_mismatch');
  }

  const counters = new Map<string, { browser: number; server: number }>();

  for (const [id, counts] of Object.entries(manifest.specs)) {
    if (!safeSpec(id)) {
      throw new Error('invalid_capture_spec');
    }

    counters.set(id, { browser: 0, server: 0 });

    if (!passedOnce(manifest, counts)) {
      issue(id, 'incomplete-test-run');
    }
  }
  yield manifest;

  for (const file of readdirSync(dir)
    .filter((name) => /^raw-[\da-f-]+\.json$/.test(name))
    .sort()) {
    const raw = readJson<Raw>(join(dir, file));

    if (!validRaw(raw, counters)) {
      throw new Error('unexpected_capture_record');
    }

    if (raw.spec) {
      counters.get(raw.spec)![raw.source]++;
    }

    yield raw;
  }
  for (const [id, count] of counters) {
    if (count.browser !== manifest.specs[id].expected || !count.server) {
      issue(id, 'missing-capture');
    }
  }
}

function validRaw(raw: Raw, specs: ReadonlyMap<string, unknown>): boolean {
  return (
    raw.schema === schema &&
    (raw.spec === null || specs.has(raw.spec)) &&
    ['browser', 'server'].includes(raw.source) &&
    raw.issues.every((reason) => captureIssues.includes(reason))
  );
}

export function buildMap(inputs: string[], output: string): CoverageMap {
  const baseSha = baseline();
  const config = configFingerprint(baseSha);
  const outputDirectory = captureDirectory(dirname(output));
  const lookup = sourceLookup();
  const { mappings, artifactHashes } = artifactMappings();
  const expectedTests = new Map<string, number>();
  const specHits = new Map<string, Set<string>>();
  const sharedHits = new Set<string>();
  const dictionary = new Map<string, FunctionRecord>();
  const reasons = new Map<string, Set<string>>();
  const fingerprints = new Set<string>();

  function issue(spec: string, reason: string): void {
    const entries = reasons.get(spec) ?? new Set();

    entries.add(reason);
    reasons.set(spec, entries);
  }

  function registerManifest(entry: Manifest): void {
    fingerprints.add(entry.fingerprints.runtime);
    for (const [id, counts] of Object.entries(entry.specs)) {
      const previous = expectedTests.get(id);

      if (previous !== undefined && previous !== counts.expected) {
        issue(id, 'different-test-counts');
      }

      expectedTests.set(id, counts.expected);

      if (!specHits.has(id)) {
        specHits.set(id, new Set());
      }
    }
  }

  function registerHits(entry: Raw): void {
    const target = entry.spec ? specHits.get(entry.spec)! : sharedHits;
    const hits = recordHits(entry, lookup, mappings, (reason) => issue(entry.spec ?? 'shared', reason));

    for (const { file, name, kind, span } of hits) {
      const record = { file, name, kind, span };
      const key = identity(record);

      dictionary.set(key, record);
      target.add(key);
    }
  }

  for (const input of inputs) {
    for (const entry of readRun(input, baseSha, config, issue)) {
      if ('baseSha' in entry) {
        registerManifest(entry);
      } else {
        registerHits(entry);
      }
    }
  }

  if (fingerprints.size !== 1 || !specHits.size) {
    throw new Error('incompatible_or_empty_capture_set');
  }

  const keys = [...dictionary.keys()].sort();
  const ids = new Map(keys.map((key, index) => [key, index]));
  const numbers = (hits: Set<string>) => [...hits].map((key) => ids.get(key)!).sort((a, b) => a - b);
  const map: CoverageMap = {
    schema,
    baseSha,
    fingerprints: { config, runtime: [...fingerprints][0], artifacts: digest([...artifactHashes].sort().join('\n')) },
    specs: Object.fromEntries(
      [...specHits].sort(([a], [b]) => a.localeCompare(b)).map(([id, hits]) => [id, numbers(hits)]),
    ),
    functions: keys.map((key) => dictionary.get(key)!),
    shared: numbers(sharedHits),
    specTests: Object.fromEntries(expectedTests),
    incomplete: Object.fromEntries(
      [...reasons].sort(([a], [b]) => a.localeCompare(b)).map(([id, issues]) => [id, [...issues].sort()]),
    ),
  };

  writeFileSync(join(outputDirectory, basename(output)), gzipSync(JSON.stringify(map)), {
    flag: 'wx',
    mode: 0o600,
  });

  return map;
}
