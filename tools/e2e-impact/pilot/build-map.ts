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
  coveragePath,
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
import { astroScriptContent, lineStarts, points, remap, type Point } from './remap';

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

  function verifySource(file: string, text: string, { content, astroScript }: Point): void {
    if (content === undefined) {
      return;
    }

    const key = astroScript === undefined ? file : `${file}?${astroScript}`;
    const checked = verified.get(key) ?? new Set<string>();

    if (checked.has(content)) {
      return;
    }

    const original = astroScript === undefined ? text : astroScriptContent(join(root, file), text, astroScript);

    if (content !== original) {
      throw new Error('source-content-mismatch');
    }

    checked.add(content);
    verified.set(key, checked);
  }

  function lookup(point: Point): FunctionRecord | undefined {
    const resolved = repoFile(point.file);
    const file = resolved && eligible.has(resolved) ? resolved : point.angularFile;

    if (!file || !eligible.has(file)) {
      return;
    }

    const info = load(file);

    verifySource(file, info.text, point);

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

export function generatedArtifact(artifact: string, code: string): boolean {
  if (
    /^dist\/apps\/web\/app\/server\/(?:angular-app-engine-manifest|(?:en|es)\/angular-app-manifest)\.mjs$/.test(
      artifact,
    )
  ) {
    return /^\s*export default \{/.test(code);
  }

  if (/^dist\/apps\/web\/app\/server\/(?:en|es)\/assets-chunks\/index_(?:csr|server)_html\.mjs$/.test(artifact)) {
    return /^export default `<!doctype html>/i.test(code) && code.trimEnd().endsWith('`;');
  }

  if (artifact === 'dist/apps/web/gateway/app.js') {
    return /^export \{ [\w ,]+ \} from "\.\/chunks\/app-[\w-]+\.js";\s*$/.test(code);
  }

  if (artifact === 'dist/apps/web/api/app.js') {
    // Rolldown can move the whole API entry into a mapped chunk and leave a CommonJS export facade.
    const [header, dependency, ...exports] = code.trimEnd().split('\n');

    return (
      header === 'Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });' &&
      /^const require_app = require\("\.\/chunks\/app-[\w-]+\.js"\);$/.test(dependency) &&
      exports.length > 0 &&
      exports.every((line) => /^exports\.(\w+) = require_app\.\1;$/.test(line))
    );
  }

  if (/^dist\/apps\/web\/site\/server\/chunks\/_virtual_astro_logger_[\w-]+\.mjs$/.test(artifact)) {
    return /^export \{ [\w ,]+ \} from "\.\/_virtual_astro_logger_[\w-]+\.mjs";\s*$/.test(code);
  }

  if (/^dist\/apps\/web\/site\/server\/chunks\/rolldown-runtime_[\w-]+\.mjs$/.test(artifact)) {
    return /^import [^\n]+\n\/\/ \\0rolldown\/runtime\.js\n/.test(code);
  }

  if (/^dist\/apps\/web\/site\/server\/chunks\/noop-entrypoint_[\w-]+\.mjs$/.test(artifact)) {
    return code.trim() === '// \\0virtual:astro:actions/noop-entrypoint\nvar server = {};\nexport { server };';
  }

  if (/^dist\/apps\/web\/site\/server\/chunks\/_virtual_astro_server-island-manifest_[\w-]+\.mjs$/.test(artifact)) {
    return (
      code.trim() ===
      [
        '// \\0virtual:astro:server-island-manifest',
        'var serverIslandMap = /* @__PURE__ */ new Map([]);',
        'var serverIslandNameMap = /* @__PURE__ */ new Map([]);',
        'export { serverIslandMap, serverIslandNameMap };',
      ].join('\n')
    );
  }

  return (
    artifact === 'dist/apps/web/site/server/virtual_astro_middleware.mjs' &&
    code.trim() === '// \\0noop-middleware\nvar onRequest = (_, next) => next();\nexport { onRequest };'
  );
}

function artifactMappings() {
  const artifactHashes = new Set<string>();
  const decoded = new Map<string, Point[] | string>();

  function mappings(artifact: string, scriptHash: string, mapHash: string | null): Point[] | string {
    if (!safeArtifact(artifact)) {
      return 'unknown-artifact';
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
      const text = code.toString('utf8');

      if (digest(code) !== scriptHash) {
        result = 'stale-artifact';
      } else if (mapHash) {
        const map = readFileSync(`${file}.map`);

        result = digest(map) === mapHash ? points(text, map.toString('utf8'), file) : 'stale-artifact';
      } else {
        result = generatedArtifact(artifact, text) ? [] : 'missing-sourcemap';
      }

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
      } catch (error) {
        report(
          error instanceof Error && error.message === 'source-content-mismatch' ? error.message : 'unreadable-source',
        );

        return undefined;
      }
    });
  });
}

function passedOnce(counts: Manifest['specs'][string]): boolean {
  return counts.expected > 0 && counts.passed === counts.expected && counts.attempts === counts.expected;
}

export function openRun(input: string) {
  const path = coveragePath(input);
  let files: string[];

  try {
    files = readdirSync(path);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw new Error('capture_missing', { cause: error });
    }

    throw error;
  }

  if (!files.length) {
    throw new Error('capture_empty');
  }

  if (!files.includes('manifest.json')) {
    throw new Error('capture_missing');
  }

  const dir = captureDirectory(path, false);
  let manifest: Manifest;

  try {
    manifest = readJson<Manifest>(join(dir, 'manifest.json'));
  } catch {
    throw new Error('invalid_capture_manifest');
  }

  if (!manifest || typeof manifest.passed !== 'boolean' || !manifest.specs || !manifest.fingerprints) {
    throw new Error('invalid_capture_manifest');
  }

  if (!manifest.passed) {
    throw new Error('capture_failed');
  }

  const records = files.filter((name) => /^raw-[\da-f-]+\.json$/.test(name)).sort();

  if (!Object.keys(manifest.specs).length || !records.length) {
    throw new Error('capture_empty');
  }

  return { dir, manifest, records };
}

function* readRun(
  { dir, manifest, records }: ReturnType<typeof openRun>,
  baseSha: string,
  config: string,
  issue: (id: string, reason: string) => void,
) {
  if (manifest.schema !== schema || manifest.baseSha !== baseSha || manifest.fingerprints.config !== config) {
    throw new Error('capture_baseline_or_config_mismatch');
  }

  const counters = new Map<string, { browser: number; server: number }>();

  for (const [id, counts] of Object.entries(manifest.specs)) {
    if (!safeSpec(id)) {
      throw new Error('invalid_capture_spec');
    }

    counters.set(id, { browser: 0, server: 0 });

    if (!passedOnce(counts)) {
      issue(id, 'incomplete-test-run');
    }
  }
  yield manifest;

  for (const file of records) {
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
  const runs = inputs.map(openRun);
  const baseSha = baseline();
  const config = configFingerprint(baseSha);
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

  for (const run of runs) {
    for (const entry of readRun(run, baseSha, config, issue)) {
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

  const outputDirectory = captureDirectory(dirname(output));

  writeFileSync(join(outputDirectory, basename(output)), gzipSync(JSON.stringify(map)), {
    flag: 'wx',
    mode: 0o600,
  });

  return map;
}
