import assert from 'node:assert/strict';
import { test } from 'node:test';

import { httpOperations } from '../../libs/web/backend/shared/src/lib/observability/lib/http-operations';

import { aggregateTraces, fetchWindow, formatReport } from './telemetry-report.mjs';

const traceID = '1'.repeat(32);
const latestTraceID = '2'.repeat(32);

function span(id, name, fields = {}, duration = 100_000, startTime = 10) {
  return {
    traceId: traceID,
    spanId: id.toString(16).padStart(16, '0'),
    name,
    startTimeUnixNano: String(startTime * 1000),
    endTimeUnixNano: String((startTime + duration) * 1000),
    attributes: Object.entries(fields).map(([key, value]) => ({
      key,
      value: typeof value === 'string' ? { stringValue: value } : { intValue: String(value) },
    })),
  };
}

const fixture = {
  result: {
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'web-gateway' } }] },
        scopeSpans: [
          {
            spans: [
              span(1, 'http.request', { operation: 'auth.session.read', outcome: 'success' }),
              span(
                2,
                'http.request',
                { operation: 'auth.session.read', outcome: 'rejected', 'error.category': 'forbidden' },
                200_000,
                11,
              ),
              span(
                3,
                'http.request',
                { operation: 'auth.session.read', outcome: 'error', 'error.category': 'internal' },
                300_000,
                12,
              ),
              span(4, 'frontend.flow', { flow: 'signin_password', outcome: 'cancelled', duration_ms: 350 }),
              span(5, 'frontend.flow', { flow: 'signin_password', outcome: 'success', duration_ms: 900 }),
              span(6, 'frontend.vault.phase', { phase: 'webauthn_result', outcome: 'success', duration_ms: 33 }),
              span(7, 'auth.session.lost'),
              span(8, 'http.request', { operation: 'auth.synthetic-private', outcome: 'error' }),
              span(9, 'frontend.flow', { flow: 'synthetic-private', outcome: 'error', duration_ms: 42 }),
              span(10, 'frontend.flow', { flow: 'recovery', outcome: 'error', duration_ms: 42 }, 400, 9),
              span(11, 'http.request', { operation: 'auth.session.read', outcome: 'cancelled' }),
              span(12, 'http.request', { operation: 'auth.session.read', outcome: 'unknown' }),
              span(13, 'frontend.usage', { event: 'cloud_opened' }),
              {
                ...span(
                  14,
                  'http.request',
                  { operation: 'auth.session.read', outcome: 'rejected', 'error.category': 'forbidden' },
                  200_000,
                  13,
                ),
                traceId: latestTraceID,
              },
              span(15, 'http.request', { operation: 'site.page', outcome: 'rejected', 'error.category': 'not_found' }),
              span(16, 'http.request', {
                operation: 'api.unmatched',
                outcome: 'rejected',
                'error.category': 'not_found',
              }),
            ],
          },
        ],
      },
    ],
  },
};

function envelope(spans) {
  const [{ resource }] = fixture.result.resourceSpans;

  return { result: { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] } };
}

function requestAt(index, at) {
  return {
    ...span(index, 'http.request', { operation: 'api.home', outcome: 'success' }, 100_000, at * 1_000),
    traceId: index.toString(16).padStart(32, '0'),
  };
}

test('aggregates windowed, unique approved spans and formats only approved fields', () => {
  const result = aggregateTraces([fixture, fixture], { start: 10 });
  const formatted = formatReport(result);

  assert.match(formatted, /operation auth\.session\.read \| 5 \| 0 \| 60\.0% \| 1 \| 200\.0 \| 300\.0/);
  assert.match(formatted, /operation site\.page \| 1 \| 1 \| — \| 0 \| 100\.0 \| 100\.0/);
  assert.match(formatted, /operation api\.unmatched \| 1 \| 0 \| 100\.0%/);
  assert.match(formatted, /flow signin_password \| 2 \| 0 \| 0\.0% \| 1 \| 350\.0 \| 900\.0/);
  assert.match(formatted, /phase webauthn_result \| 1 \| 0 \| 0\.0% \| 0 \| 33\.0 \| 33\.0/);
  assert.match(formatted, /signal auth\.session\.lost \| 1 \| 0 \| 100\.0% \| 0 \| — \| —/);
  assert.match(formatted, /event cloud_opened \| 1 \| 0 \| 0\.0% \| 0 \| — \| —/);
  assert.deepEqual(
    result.failures.map(({ name, category, count, at, traceId }) => [name, category, count, at, traceId]),
    [
      ['auth.session.read', 'forbidden', 2, 13, latestTraceID],
      ['auth.session.read', 'internal', 1, 12, traceID],
      ['api.unmatched', 'not_found', 1, 10, traceID],
      ['auth.session.lost', 'error', 1, 10, traceID],
    ],
  );
  assert.ok(formatted.split('\n').includes(`auth.session.read | forbidden | 2 | ${latestTraceID}`));
  assert.doesNotMatch(formatted, /synthetic-private|recovery/);
});

test('formats an empty window', () => {
  assert.equal(formatReport(aggregateTraces([])), 'No matching telemetry in the selected window.');
});

test('keeps all approved failure groups in the command-line report', () => {
  const operations = Object.values(httpOperations).slice(0, 24);
  const spans = operations.map((operation, index) =>
    span(index + 1, 'http.request', { operation, outcome: 'error' }, 100_000, index),
  );
  const result = aggregateTraces([envelope(spans)]);

  assert.equal(result.failures.length, 24);
  assert.equal(result.failures[0].at, 23);
});

test('subdivides capped searches at the millisecond midpoint', async (context) => {
  const start = Date.UTC(2026, 11, 16);
  const middle = start + 1_500;
  const end = start + 3_001;
  const capped = envelope(Array.from({ length: 100 }, (_, index) => requestAt(index + 1, middle + index)));
  const first = envelope([requestAt(101, start)]);
  const second = envelope([requestAt(102, end)]);
  const responses = [capped, first, second];
  const fetchMock = context.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(new Response(JSON.stringify(responses.shift()))),
  );

  const result = await fetchWindow('http://127.0.0.1:16686', {}, 'http.request', start, end);

  assert.deepEqual(result, [first, second]);
  assert.deepEqual(
    fetchMock.mock.calls.map(({ arguments: [url] }) =>
      ['query.startTimeMin', 'query.startTimeMax'].map((name) => Date.parse(url.searchParams.get(name))),
    ),
    [
      [start, end],
      [start, middle],
      [middle, end],
    ],
  );
});
