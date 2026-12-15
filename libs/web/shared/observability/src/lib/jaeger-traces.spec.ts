import { describe, expect, it } from 'vitest';

import { aggregateTraces } from './jaeger-traces';

const traceId = 'a'.repeat(32);
const privateMarker = 'SYNTHETIC_PRIVATE_ATTRIBUTE';
const operation = 'observability.example';
const operationFeatures = new Map([
  [operation, 'observability'],
  ['auth.session.read', 'auth'],
] as const);
const featureForOperation = (value: unknown) =>
  typeof value === 'string' ? [...operationFeatures].find(([name]) => name === value)?.[1] : undefined;
const attribute = (key: string, value: string | number) => ({
  key,
  value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value },
});
const span = (id: number, name: string, milliseconds: number, attributes: ReturnType<typeof attribute>[]) => ({
  name,
  traceId,
  spanId: id.toString(16).padStart(16, '0'),
  startTimeUnixNano: String(id * 1_000_000),
  endTimeUnixNano: String((id + milliseconds) * 1_000_000),
  attributes: [...attributes, attribute('url.full', privateMarker)],
});
const envelope = (spans: unknown[], service = 'web-gateway') => ({
  result: {
    resourceSpans: [{ resource: { attributes: [attribute('service.name', service)] }, scopeSpans: [{ spans }] }],
  },
});

describe('Jaeger v3 trace aggregation', () => {
  it('uses nearest rank, excludes cancellations from failed counts, and deduplicates spans', () => {
    const durations = Array.from({ length: 20 }, (_, index) => index + 1);
    const outcomes = new Map([
      [20, 'error'],
      [19, 'rejected'],
      [18, 'cancelled'],
    ]);
    const fixture = envelope(
      durations.map((duration) =>
        span(duration, 'http.request', duration, [
          attribute('operation', operation),
          attribute('outcome', outcomes.get(duration) ?? 'success'),
        ]),
      ),
    );

    const { backend } = aggregateTraces([fixture, fixture], featureForOperation, { start: 0, end: 24_000 });

    expect(backend).toMatchObject({
      groups: [
        {
          key: 'operation observability.example',
          kind: 'operation',
          name: operation,
          count: 20,
          failed: 2,
          cancelled: 1,
          failureRate: 0.1,
          p50: 10,
          p95: 19,
        },
      ],
      failures: [
        { key: 'operation observability.example', feature: 'observability', outcome: 'error', traceId, at: 20_000 },
        { key: 'operation observability.example', feature: 'observability', outcome: 'rejected', traceId, at: 19_000 },
      ],
    });
  });

  it('uses the reported browser duration, and drops private or malformed names, IDs and times', () => {
    const flow = span(2, 'frontend.flow', 1, [
      attribute('flow', 'telemetry_example'),
      attribute('outcome', 'success'),
      attribute('duration_ms', 321),
    ]);
    const result = aggregateTraces(
      [
        envelope([flow], 'web-api'),
        envelope([
          flow,
          null,
          { ...flow, traceId: '0'.repeat(32) },
          { ...flow, traceId: privateMarker },
          { ...flow, spanId: privateMarker },
          { ...flow, startTimeUnixNano: privateMarker },
          { ...flow, startTimeUnixNano: '1' },
          span(3, 'http.request', 1, [attribute('operation', privateMarker), attribute('outcome', 'error')]),
          span(4, 'frontend.flow', 1, [
            attribute('flow', privateMarker),
            attribute('outcome', 'error'),
            attribute('duration_ms', 5),
          ]),
          span(5, 'auth.session.lost', 1, []),
          span(6, 'frontend.vault.phase', 1, [
            attribute('phase', 'webauthn_result'),
            attribute('outcome', 'cancelled'),
            attribute('duration_ms', 12),
          ]),
          span(7, 'auth.session.lost', 1, []),
        ]),
      ],
      featureForOperation,
      { start: 1_000, end: 6_000 },
    );

    expect(result.usage.groups).toMatchObject([
      { key: 'signal auth.session.lost', count: 1, failureRate: 1, p50: null, p95: null },
      { key: 'flow telemetry_example', count: 1, failureRate: 0, p50: 321, p95: 321 },
      { key: 'phase webauthn_result', count: 1, cancelled: 1, failureRate: 0, p50: 12, p95: 12 },
    ]);
    expect(result.usage.failures).toEqual([
      { key: 'signal auth.session.lost', feature: 'auth', outcome: 'error', traceId, at: 5_000 },
    ]);
    expect(JSON.stringify(result)).not.toContain(privateMarker);
  });
  it('uses fixed bucket boundaries and isolates the filtered operation from browser usage', () => {
    const http = (
      id: number,
      duration: number,
      name: string = operation,
      outcome = 'success',
      feature = 'observability',
    ) =>
      span(id, 'http.request', duration, [
        attribute('operation', name),
        attribute('outcome', outcome),
        attribute('feature', feature),
      ]);
    const fixture = envelope([
      http(1, 5),
      http(2, 10),
      http(3, 20, operation, 'error'),
      http(5, 30, 'auth.session.read', 'success', 'auth'),
      http(6, 40, operation, 'success', privateMarker),
      http(25, 90, operation, 'cancelled'),
      http(26, 100),
      span(7, 'frontend.usage', 1, [attribute('event', 'observability_opened')]),
      span(8, 'frontend.usage', 1, [attribute('event', privateMarker)]),
    ]);
    const selected = aggregateTraces([fixture], featureForOperation, {
      start: 1_000,
      end: 25_000,
      feature: 'observability',
      operation,
    });
    const series = selected.backend.series[0];

    expect(series.feature).toBe('observability');
    expect(series.buckets).toHaveLength(12);
    expect(series.buckets[0]).toMatchObject({ at: 1_000, count: 2, failed: 0, p50: 5, p95: 10 });
    expect(series.buckets[1]).toMatchObject({ at: 3_000, count: 1, failed: 1, failureRate: 1, p50: 20, p95: 20 });
    expect(series.buckets[2]).toMatchObject({ at: 5_000, count: 0, p50: null, p95: null });
    expect(series.buckets[11]).toMatchObject({ at: 23_000, count: 1, cancelled: 1, failed: 0, p95: 90 });
    expect(selected.backend.operations).toEqual([operation]);
    expect(selected.usage.groups).toMatchObject([{ kind: 'event', name: 'observability_opened', count: 1 }]);
    expect(JSON.stringify(selected)).not.toContain(privateMarker);

    const grouped = aggregateTraces([fixture], featureForOperation, { start: 1_000, end: 25_000 });

    expect(grouped.backend.series.map(({ feature }) => feature)).toEqual(['auth', 'observability']);
  });
});
