import { expect, test } from './fixtures/http';

test(
  'exports one completion, span and metric contribution per successful or failed request',
  { tag: ['@api', '@telemetry'] },
  async ({ request, telemetry: telemetryFiles }) => {
    const success = await request.get('/');
    const missing = await request.get('/synthetic-missing');
    const body = await success.json();
    const ids = [success, missing].map((response) => response.headers()['x-request-id']);

    expect(success.status()).toBe(200);
    expect(body).toEqual({ message: 'Hello API' });
    expect(missing.status()).toBe(404);

    await expect
      .poll(async () => {
        const telemetry = await telemetryFiles.read();
        const logs = telemetry.logs.filter((log) => ids.includes(log.requestId as string));

        return telemetry.spans.filter((span) =>
          logs.some((log) => log.spanId === (span.context as { spanId: string }).spanId),
        ).length;
      })
      .toBe(2);

    const telemetry = await telemetryFiles.read();
    const completions = telemetry.logs.filter((log) => ids.includes(log.requestId as string));
    const outcomes = [
      { operation: 'api.home', outcome: 'success', status: 200, category: 'none' },
      { operation: 'api.unmatched', outcome: 'rejected', status: 404, category: 'not_found' },
    ];

    expect(completions).toHaveLength(2);
    expect(completions.map((log) => [log.outcome, log.status])).toEqual(
      outcomes.map(({ outcome, status }) => [outcome, status]),
    );
    for (const [index, log] of completions.entries()) {
      const span = telemetry.spans.find((entry) => (entry.context as { spanId: string }).spanId === log.spanId);
      const { operation, outcome, status, category } = outcomes[index];

      expect(span?.name).toBe('http.request');
      expect(span?.attributes).toEqual({
        operation,
        outcome,
        'http.response.status_code': status,
        feature: 'api',
        'error.category': category,
      });
      expect(span?.parent).toBeUndefined();
    }

    await expect
      .poll(async () => {
        const exported = await telemetryFiles.read();
        const latest = exported.metrics.at(-1) as
          | {
              scopeMetrics: { metrics: { descriptor: { name: string }; dataPoints: { value: number }[] }[] }[];
            }
          | undefined;
        const metrics = latest?.scopeMetrics.flatMap((scope) => scope.metrics) ?? [];
        const counter = metrics.find((metric) => metric.descriptor.name === 'http.server.requests');
        const duration = metrics.find((metric) => metric.descriptor.name === 'http.server.request.duration');
        const expected = exported.logs.filter((log) => log.event === 'http.request').length;

        return {
          allRequestsCounted: counter?.dataPoints.reduce((sum, point) => sum + point.value, 0) === expected,
          bothOutcomesTimed: (duration?.dataPoints.length ?? 0) >= 2,
        };
      })
      .toEqual({ allRequestsCounted: true, bothOutcomesTimed: true });
  },
);
