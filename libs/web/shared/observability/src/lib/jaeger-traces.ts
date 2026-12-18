import {
  browserFlowFeature,
  browserFlows,
  browserOutcomes,
  browserUsageFeature,
  includesValue,
  isBrowserUsageEvent,
  maximumActivityDurationMs,
  vaultPhases,
} from './activity';
import type { TelemetryFeature } from './features';

export const traceService = 'web-gateway';
export const traceOperations = [
  'http.request',
  'realtime.operation',
  'job.execute',
  'frontend.flow',
  'frontend.usage',
  'frontend.vault.phase',
  'auth.session.lost',
] as const;

export const telemetryWindows = ['1h', '6h', '24h', '48h'] as const;
export const telemetryWindowHours = { '1h': 1, '6h': 6, '24h': 24, '48h': 48 } as const;
export type TelemetryWindow = (typeof telemetryWindows)[number];
export type TelemetrySelection = { window: TelemetryWindow; feature?: TelemetryFeature; operation?: string };

const bucketCount = 12;

const httpOutcomes = ['success', 'rejected', 'cancelled', 'error'] as const;
const errorCategories = [
  'cancelled',
  'unavailable',
  'internal',
  'invalid_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'rate_limited',
  'rejected',
] as const;

export const telemetryFailureCategories = [...errorCategories, 'error'] as const;

type ErrorCategory = (typeof errorCategories)[number] | 'none';

const traceIdPattern = /^(?!0+$)[a-f0-9]{32}$/;
const spanIdPattern = /^(?!0+$)[a-f0-9]{16}$/;
const timestampPattern = /^\d{1,20}$/;

export type TelemetryKind = 'operation' | 'flow' | 'phase' | 'signal' | 'event';
export type TelemetryFailure = {
  key: string;
  name: string;
  feature: TelemetryFeature;
  category: (typeof telemetryFailureCategories)[number];
  count: number;
  traceId: string;
  at: number;
};
type TelemetryMetrics = {
  count: number;
  failed: number;
  cancelled: number;
  notFound: number;
  failureRate: number;
  p50: number | null;
  p95: number | null;
};
export type TelemetryGroup = TelemetryMetrics & {
  key: string;
  kind: TelemetryKind;
  name: string;
  feature: TelemetryFeature;
};
export type TelemetrySeries = {
  feature: TelemetryFeature;
  buckets: (TelemetryMetrics & { at: number })[];
};
type TelemetrySection = { groups: TelemetryGroup[]; failures: TelemetryFailure[] };
type TelemetrySummary = {
  backend: TelemetrySection & { series: TelemetrySeries[]; operations: string[] };
  usage: TelemetrySection;
};
export type ObservabilitySnapshot =
  | { state: 'disabled' | 'query_error' }
  | ({ state: 'ready' } & TelemetrySummary &
      ({ limited: false } | { limited: true; coveredRange: { start: number; end: number } | null }));

type OperationCatalog = {
  featureForOperation: (value: unknown) => TelemetryFeature | undefined;
  isPublicPageOperation: (operation: string) => boolean;
};

type Event = Pick<TelemetryGroup, 'feature' | 'kind' | 'name'> & {
  outcome: (typeof httpOutcomes)[number];
  category?: ErrorCategory;
  notFound?: boolean;
  durationMs?: number;
};
type Counts = Pick<TelemetryMetrics, 'count' | 'failed' | 'cancelled' | 'notFound'> & { durations: number[] };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function attribute(attributes: unknown, name: string): string | number | undefined {
  const value = record(record(items(attributes).find((item) => record(item)['key'] === name))['value']);
  const { stringValue, doubleValue, intValue } = value;

  if (typeof stringValue === 'string') {
    return stringValue;
  }

  if (typeof doubleValue === 'number') {
    return doubleValue;
  }

  return typeof intValue === 'string' && /^\d+$/.test(intValue) ? Number(intValue) : undefined;
}

export function traceServiceForOperation(operation: string) {
  return operation === 'job.execute' ? 'worker' : traceService;
}

/** Jaeger v3 emits OTLP envelopes that can include spans from multiple services. */
function* serviceSpans(envelopes: readonly unknown[]) {
  for (const envelope of envelopes) {
    for (const item of items(record(record(envelope)['result'])['resourceSpans'])) {
      const resource = record(item);

      const service = attribute(record(resource['resource'])['attributes'], 'service.name');

      const spans = items(resource['scopeSpans']).flatMap((scope) => items(record(scope)['spans']).map(record));

      yield* spans.filter(({ name }) => typeof name === 'string' && service === traceServiceForOperation(name));
    }
  }
}

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function spanIdentity(span: Record<string, unknown>) {
  const { traceId, spanId, startTimeUnixNano: startTime } = span;

  if (matches(traceId, traceIdPattern) && matches(spanId, spanIdPattern) && matches(startTime, timestampPattern)) {
    return { traceId, id: `${traceId}/${spanId}`, startTime, at: Number(BigInt(startTime) / BigInt(1000)) };
  }

  return undefined;
}

/** Returns the first covered millisecond when the newest-first Badger search reaches its depth. */
export function limitedSearchStart(
  traces: readonly unknown[],
  spanName: string,
  start: number,
  end: number,
  depth: number,
): number | undefined {
  const latestByTrace = new Map<string, number>();

  for (const span of serviceSpans(traces)) {
    if (span['name'] !== spanName) {
      continue;
    }

    const identity = spanIdentity(span);

    if (identity && identity.at >= start * 1_000 && identity.at <= end * 1_000) {
      const { traceId, at } = identity;

      latestByTrace.set(traceId, Math.max(at, latestByTrace.get(traceId) ?? at));
    }
  }

  if (latestByTrace.size >= depth) {
    // Badger ranks each trace by its latest matching span. Other traces can tie at the cutoff.
    return Math.floor(Math.min(...latestByTrace.values()) / 1_000) + 1;
  }

  return undefined;
}

function emptyCounts(): Counts {
  return { count: 0, failed: 0, cancelled: 0, notFound: 0, durations: [] };
}

function failureCategory({ outcome, category, notFound }: Event): TelemetryFailure['category'] | undefined {
  if ((outcome === 'error' || outcome === 'rejected') && category !== 'none' && !notFound) {
    return category ?? outcome;
  }

  return undefined;
}

function tally(counts: Counts, event: Event): void {
  const { outcome, durationMs, notFound } = event;

  counts.count++;

  if (durationMs !== undefined) {
    counts.durations.push(durationMs);
  }

  if (notFound) {
    counts.notFound++;
  } else if (outcome === 'cancelled') {
    counts.cancelled++;
  } else if (failureCategory(event)) {
    counts.failed++;
  }
}

function metrics({ durations, ...counts }: Counts): TelemetryMetrics {
  durations.sort((a, b) => a - b);
  const rateCount = counts.count - counts.notFound;

  return {
    ...counts,
    failureRate: rateCount ? counts.failed / rateCount : 0,
    p50: durations[Math.ceil(durations.length * 0.5) - 1] ?? null,
    p95: durations[Math.ceil(durations.length * 0.95) - 1] ?? null,
  };
}

function collectSection() {
  const groups = new Map<string, Pick<Event, 'feature' | 'kind' | 'name'> & { counts: Counts }>();
  const failures = new Map<string, TelemetryFailure>();

  return {
    add(event: Event, { traceId, at }: { traceId: string; at: number }): void {
      const { feature, kind, name } = event;
      const key = `${kind} ${name}`;
      const group = groups.get(key) ?? { feature, kind, name, counts: emptyCounts() };

      tally(group.counts, event);
      groups.set(key, group);

      const category = failureCategory(event);

      if (!category) {
        return;
      }

      const failureKey = `${key} ${category}`;
      const previous = failures.get(failureKey);
      const example =
        !previous || at > previous.at || (at === previous.at && traceId < previous.traceId)
          ? { at, traceId }
          : previous;

      failures.set(failureKey, {
        key: failureKey,
        feature,
        name,
        category,
        count: (previous?.count ?? 0) + 1,
        at: example.at,
        traceId: example.traceId,
      });
    },
    summary(): TelemetrySection {
      return {
        groups: [...groups.entries()]
          .sort(([a, first], [b, second]) => first.feature.localeCompare(second.feature) || a.localeCompare(b))
          .map(([key, { counts, ...group }]) => ({ key, ...group, ...metrics(counts) })),
        failures: [...failures.values()].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)),
      };
    },
  };
}

export function aggregateTraces(
  traces: readonly unknown[],
  operationsCatalog: OperationCatalog,
  { start, end, feature, operation }: { start: number; end: number; feature?: TelemetryFeature; operation?: string },
): TelemetrySummary {
  const backend = collectSection();
  const usage = collectSection();
  const operations = new Set<string>();
  const series = new Map<TelemetryFeature, Counts[]>();
  const seen = new Set<string>();
  const duration = end - start;

  for (const span of duration > 0 ? serviceSpans(traces) : []) {
    const identity = spanIdentity(span);

    if (!identity || identity.at < start || identity.at > end || seen.has(identity.id)) {
      continue;
    }

    const event = classify(span, identity.startTime, operationsCatalog);

    if (!event || (feature && event.feature !== feature)) {
      continue;
    }

    seen.add(identity.id);

    if (event.kind !== 'operation') {
      usage.add(event, identity);
      continue;
    }

    operations.add(event.name);

    if (!operation || event.name === operation) {
      backend.add(event, identity);

      const buckets = series.get(event.feature) ?? Array.from({ length: bucketCount }, emptyCounts);
      const index = Math.min(bucketCount - 1, Math.floor(((identity.at - start) * bucketCount) / duration));

      tally(buckets[index], event);
      series.set(event.feature, buckets);
    }
  }

  return {
    backend: {
      ...backend.summary(),
      operations: [...operations].sort(),
      series: [...series.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, buckets]) => ({
          feature: name,
          buckets: buckets.map((counts, index) => ({
            at: start + Math.ceil((index * duration) / bucketCount),
            ...metrics(counts),
          })),
        })),
    },
    usage: usage.summary(),
  };
}

function httpDuration(startTime: string, endTime: unknown): number | undefined {
  if (!matches(endTime, timestampPattern)) {
    return undefined;
  }

  const nanos = BigInt(endTime) - BigInt(startTime);

  return nanos >= 0 ? Number(nanos) / 1_000_000 : undefined;
}

function classify(
  span: Record<string, unknown>,
  startTime: string,
  operationsCatalog: OperationCatalog,
): Event | undefined {
  if (span['name'] === 'http.request' || span['name'] === 'realtime.operation' || span['name'] === 'job.execute') {
    return classifyBackend(span, startTime, operationsCatalog);
  }

  return classifyBrowser(span);
}

function classifyBackend(
  { name, attributes, endTimeUnixNano: endTime }: Record<string, unknown>,
  startTime: string,
  { featureForOperation, isPublicPageOperation }: OperationCatalog,
): Event | undefined {
  const outcome = attribute(attributes, 'outcome');
  const operation = attribute(attributes, 'operation');
  const feature = featureForOperation(operation);
  const recordedFeature = attribute(attributes, 'feature');
  const durationMs = httpDuration(startTime, endTime);

  // Derive the feature from the reviewed operation for both new and pre-upgrade traces.
  if (
    typeof operation === 'string' &&
    feature &&
    (recordedFeature === undefined || recordedFeature === feature) &&
    (name !== 'realtime.operation' || feature === 'realtime') &&
    (name === 'job.execute' ? feature === 'mail' && operation === 'mail.deliver' : feature !== 'mail') &&
    includesValue(httpOutcomes, outcome) &&
    durationMs !== undefined
  ) {
    const value = attribute(attributes, 'error.category');
    const category = value === 'none' || includesValue(errorCategories, value) ? value : undefined;

    return {
      kind: 'operation',
      feature,
      name: operation,
      outcome,
      category,
      notFound: category === 'not_found' && isPublicPageOperation(operation),
      durationMs,
    };
  }

  return undefined;
}

function classifyBrowser(span: Record<string, unknown>): Event | undefined {
  const { name, attributes } = span;

  if (name === 'auth.session.lost') {
    return { kind: 'signal', feature: 'auth', name, outcome: 'error' };
  }

  if (name === 'frontend.usage') {
    const event = attribute(attributes, 'event');

    return isBrowserUsageEvent(event)
      ? { kind: 'event', feature: browserUsageFeature(event), name: event, outcome: 'success' }
      : undefined;
  }

  const outcome = attribute(attributes, 'outcome');

  const durationMs = attribute(attributes, 'duration_ms');

  if (
    !includesValue(browserOutcomes, outcome) ||
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs < 0 ||
    durationMs > maximumActivityDurationMs
  ) {
    return undefined;
  }

  if (name === 'frontend.flow') {
    const flow = attribute(attributes, 'flow');

    return includesValue(browserFlows, flow)
      ? { kind: 'flow', feature: browserFlowFeature(flow), name: flow, outcome, durationMs }
      : undefined;
  }

  if (name === 'frontend.vault.phase') {
    const phase = attribute(attributes, 'phase');

    return includesValue(vaultPhases, phase)
      ? { kind: 'phase', feature: 'vault', name: phase, outcome, durationMs }
      : undefined;
  }

  return undefined;
}
