import { runRules } from './rules/checks';
import { readJson, type Snapshot } from './snapshot';
import { baselineSchema, stackConfigSchema, type BaselineEntry, type StackConfig } from './spec/config';
import { spec, type Rule } from './spec/spec';

type Finding = BaselineEntry & {
  severity: Rule['severity'];
  message: string;
  status: 'open' | 'baseline' | 'exception';
};

export type Report = { findings: Finding[]; problems: string[]; failed: boolean };
export type BaselineMode = 'check' | 'init' | 'update';

export const baselineFile = 'stack-baseline.json';

function key({ rule, path }: BaselineEntry): string {
  return `${rule}:${path}`;
}

export function parseBaseline(value: unknown): BaselineEntry[] {
  const entries = baselineSchema.parse(value);

  if (new Set(entries.map(key)).size !== entries.length) {
    throw new Error('Duplicate entries in baseline.');
  }

  return entries;
}

function matchExceptions(declared: StackConfig['exceptions'], observed: Set<string>) {
  const problems: string[] = [];
  const exceptions = new Set<string>();

  for (const exception of declared) {
    const rule = spec.rules.find(({ id }) => id === exception.rule);

    if (!rule?.exceptable) {
      problems.push(`Invalid exception: "${exception.rule}" is unknown or cannot be excepted.`);
      continue;
    }

    const matches = exception.paths
      .map((path) => key({ rule: exception.rule, path }))
      .filter((entry) => observed.has(entry));

    if (matches.length === 0) {
      problems.push(
        `Stale exception for ${exception.rule} at ${exception.paths.join(', ')}. Remove it from stack.json.`,
      );
    }

    for (const match of matches) {
      exceptions.add(match);
    }
  }

  return { exceptions, problems };
}

function findingStatus(entry: BaselineEntry, exceptions: Set<string>, baseline: Set<string>): Finding['status'] {
  if (exceptions.has(key(entry))) {
    return 'exception';
  }

  return baseline.has(key(entry)) ? 'baseline' : 'open';
}

export function checkRepository(snapshot: Snapshot, mode: BaselineMode = 'check', base?: BaselineEntry[]) {
  const config = stackConfigSchema.parse(readJson(snapshot, 'stack.json'));
  const results = runRules(snapshot, config);
  const enabled = new Set(config.profiles.flatMap((profile) => spec.profiles[profile]));
  const rawFindings = spec.rules
    .filter(({ id }) => enabled.has(id))
    .flatMap(({ id, severity }) => results[id].map(({ path, message }) => ({ rule: id, severity, path, message })));
  const observed = new Set(rawFindings.map(key));
  const { exceptions, problems } = matchExceptions(config.exceptions, observed);

  const previous = mode === 'init' ? [] : parseBaseline(readJson(snapshot, baselineFile));
  const retained = previous.filter((entry) => observed.has(key(entry)));

  if (mode === 'check') {
    for (const entry of previous.filter((item) => !observed.has(key(item)))) {
      problems.push(`Stale baseline entry: ${key(entry)}. Remove it from ${baselineFile} or run --update-baseline.`);
    }
  }

  if (base !== undefined) {
    const allowed = new Set(base.map(key));

    for (const entry of previous.filter((item) => !allowed.has(key(item)))) {
      problems.push(`Baseline grew: ${key(entry)}. Remove the entry from ${baselineFile}.`);
    }
  }

  const nextBaseline =
    mode === 'init'
      ? [
          ...new Map(
            rawFindings
              .filter((entry) => !exceptions.has(key(entry)))
              .map(({ rule, path }) => {
                const entry = { rule, path };

                return [key(entry), entry];
              }),
          ).values(),
        ]
      : retained;

  const baseline = new Set(nextBaseline.map(key));
  const findings = rawFindings.map((entry): Finding => ({
    ...entry,
    status: findingStatus(entry, exceptions, baseline),
  }));
  const report: Report = {
    findings,
    problems,
    failed: problems.length > 0 || findings.some(({ severity, status }) => severity === 'error' && status === 'open'),
  };

  return { report, nextBaseline };
}
