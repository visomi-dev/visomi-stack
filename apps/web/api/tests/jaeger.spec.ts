import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { syntheticJaegerTrace } from '@visomi-stack/dev-testing';

import { createObservabilityQuery } from '../src/observability/jaeger';

const url = 'http://127.0.0.1:16686';
const configured = { JAEGER_QUERY_URL: url };
const end = Date.parse('2026-12-16T20:00:00Z');
const hour = 3_600_000;

function fullSearch(operation: string, cutoff: number, newest = end - 100) {
  const trace = syntheticJaegerTrace(operation);
  const [scope] = trace.result.resourceSpans[0].scopeSpans;
  const [, failed] = scope.spans;
  const offset = operation === 'http.request' ? 1 : 101;

  scope.spans = Array.from({ length: 100 }, (_, index) => {
    const start = index === 0 ? cutoff : newest;

    return {
      ...failed,
      traceId: (index + offset).toString(16).padStart(32, '0'),
      startTimeUnixNano: `${start}000000`,
      endTimeUnixNano: `${start + 100}000000`,
    };
  });

  return trace;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('private Jaeger query', () => {
  it.each([
    { JAEGER_QUERY_USERNAME: 'synthetic', JAEGER_QUERY_PASSWORD: 'synthetic' },
    { JAEGER_QUERY_URL: 'invalid' },
    { JAEGER_QUERY_URL: 'file:///tmp/traces' },
    { JAEGER_QUERY_URL: 'http://synthetic@localhost:16686' },
    { JAEGER_QUERY_URL: 'http://:synthetic@localhost:16686' },
    { JAEGER_QUERY_URL: `${url}?q=synthetic` },
    { JAEGER_QUERY_URL: `${url}#synthetic` },
    { ...configured, JAEGER_QUERY_PASSWORD: 'synthetic' },
    { ...configured, JAEGER_QUERY_USERNAME: 'synthetic' },
    { ...configured, JAEGER_QUERY_USERNAME: 'synthetic:name', JAEGER_QUERY_PASSWORD: 'synthetic' },
  ])('rejects misconfiguration before making a request', async (environment) => {
    const fetch = vi.fn();

    vi.stubGlobal('fetch', fetch);

    const result = await createObservabilityQuery(environment)({ window: '24h' });

    expect(result).toEqual({ state: 'query_error' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('finds the mail delivery operation under the worker service', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(end);
    const trace = syntheticJaegerTrace('job.execute', end - 1_000);
    const [resource] = trace.result.resourceSpans;

    resource.resource.attributes[0].value.stringValue = 'worker';
    for (const span of resource.scopeSpans[0].spans) {
      span.attributes.push({ key: 'operation', value: { stringValue: 'mail.deliver' } });
    }

    vi.stubGlobal(
      'fetch',
      (endpoint: URL) =>
        new Response(
          JSON.stringify(
            endpoint.searchParams.get('query.operationName') === 'job.execute' &&
              endpoint.searchParams.get('query.serviceName') === 'worker'
              ? trace
              : { result: {} },
          ),
        ),
    );

    await expect(
      createObservabilityQuery(configured)({ window: '1h', feature: 'mail', operation: 'mail.deliver' }),
    ).resolves.toMatchObject({
      state: 'ready',
      backend: {
        groups: [{ feature: 'mail', name: 'mail.deliver', count: 2, failed: 1 }],
        operations: ['mail.deliver'],
      },
    });
  });

  it('covers the common range of limited searches and discards cutoff ties from totals and buckets', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(end);
    const http = fullSearch('http.request', end - 3 * hour);
    const flow = fullSearch('frontend.flow', end - hour);
    const [flowScope] = flow.result.resourceSpans[0].scopeSpans;
    const [cutoff] = flowScope.spans;

    flowScope.spans.push(
      { ...cutoff, spanId: 'a'.repeat(16), startTimeUnixNano: `${end - 5 * hour}000000` },
      { ...cutoff, name: 'unrelated', traceId: 'c'.repeat(32), startTimeUnixNano: `${end - 6 * hour}000000` },
    );

    const responses = new Map([
      ['http.request', http],
      ['frontend.flow', flow],
    ]);

    vi.stubGlobal(
      'fetch',
      (endpoint: URL) =>
        new Response(
          JSON.stringify(responses.get(endpoint.searchParams.get('query.operationName')!) ?? { result: {} }),
        ),
    );

    const result = await createObservabilityQuery(configured)({ window: '24h' });

    expect(result).toMatchObject({
      state: 'ready',
      limited: true,
      coveredRange: { start: end - hour + 1, end },
      backend: {
        groups: [{ count: 99, failureRate: 1 }],
        failures: [{ name: 'observability.example', category: 'rejected', count: 99 }],
      },
      usage: { groups: [{ count: 99 }], failures: [{ name: 'telemetry_example', count: 99 }] },
    });

    assert(result.state === 'ready');
    const [{ buckets }] = result.backend.series;

    expect(buckets).toHaveLength(12);
    expect(buckets[0]).toMatchObject({ at: (end - hour + 1) * 1_000, count: 0 });
    expect(buckets.at(-1)).toMatchObject({ count: 99 });
  });

  it('reports no covered interval when a limited search only returns traces at the end of the window', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(end);
    const trace = fullSearch('http.request', end, end);

    vi.stubGlobal(
      'fetch',
      (endpoint: URL) =>
        new Response(
          JSON.stringify(endpoint.searchParams.get('query.operationName') === 'http.request' ? trace : { result: {} }),
        ),
    );

    await expect(createObservabilityQuery(configured)({ window: '1h' })).resolves.toEqual({
      state: 'ready',
      limited: true,
      coveredRange: null,
      backend: { groups: [], failures: [], operations: [], series: [] },
      usage: { groups: [], failures: [] },
    });
  });

  it('caps recent groups after grouping repeated failures', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(end);
    const trace = syntheticJaegerTrace('http.request', end - 1_000);
    const [scope] = trace.result.resourceSpans[0].scopeSpans;
    const [, failed] = scope.spans;
    const categories = [
      'invalid_request',
      'unauthenticated',
      'forbidden',
      'not_found',
      'conflict',
      'rate_limited',
      'rejected',
    ];
    const groups = ['observability.example', 'api.unmatched', 'auth.session.read'].flatMap((operation) =>
      categories.map((category) => ({ operation, category })),
    );
    const failures = [groups[0], ...groups, groups[0]];

    scope.spans = failures.map(({ operation, category }, index) => ({
      ...failed,
      traceId: (index + 1).toString(16).padStart(32, '0'),
      startTimeUnixNano: `${end - 1_000 + index}000000`,
      attributes: [
        { key: 'operation', value: { stringValue: operation } },
        { key: 'outcome', value: { stringValue: 'rejected' } },
        { key: 'error.category', value: { stringValue: category } },
      ],
    }));

    vi.stubGlobal(
      'fetch',
      (endpoint: URL) =>
        new Response(
          JSON.stringify(endpoint.searchParams.get('query.operationName') === 'http.request' ? trace : { result: {} }),
        ),
    );

    const result = await createObservabilityQuery(configured)({ window: '24h' });

    expect(result).toMatchObject({ state: 'ready', limited: false });

    assert(result.state === 'ready');
    expect(result.backend.failures).toHaveLength(20);
    expect(result.backend.failures[0]).toMatchObject({
      name: 'observability.example',
      category: 'invalid_request',
      count: 3,
      traceId: '17'.padStart(32, '0'),
    });
  });

  it.each([204, 200, 404])('treats an unrecognized response with status %i as a query error', async (status) => {
    vi.stubGlobal('fetch', () => new Response(status === 204 ? null : '', { status }));

    const result = await createObservabilityQuery(configured)({ window: '24h' });

    expect(result).toEqual({ state: 'query_error' });
  });

  it('passes a shared deadline and rejects redirects for all requests', async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const fetch = vi.fn(
      (_url: URL, { signal }: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
        }),
    );

    vi.stubGlobal('fetch', fetch);

    const pending = createObservabilityQuery(configured)({ window: '24h' });

    expect(timeout).toHaveBeenCalledWith(5_000);
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(fetch).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ redirect: 'error' }));

    deadline.abort();
    const result = await pending;

    expect(result).toEqual({ state: 'query_error' });
  });
});
