import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';

import { ObservabilityDashboard } from './dashboard';
import { ObservabilityDashboardApi } from './dashboard-api';

import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import type { ObservabilitySnapshot } from '@visomi-stack/web-shared-observability';

const start = Date.UTC(2026, 11, 16, 19, 45);
const end = Date.UTC(2026, 11, 16, 20);
const traceId = 'a'.repeat(32);
const empty = {
  backend: { groups: [], failures: [], operations: [], series: [] },
  usage: { groups: [], failures: [] },
};

async function dashboard(snapshot: ObservabilitySnapshot): Promise<HTMLElement> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: Session, useValue: {} },
      { provide: ObservabilityDashboardApi, useValue: { snapshot: () => of(snapshot) } },
    ],
  });

  const fixture = TestBed.createComponent(ObservabilityDashboard);

  await fixture.whenStable();

  return fixture.nativeElement;
}

afterEach(() => TestBed.resetTestingModule());

it('renders recent groups with a category label, count, UTC time and example trace', async () => {
  const host = await dashboard({
    ...empty,
    state: 'ready',
    limited: false,
    backend: {
      ...empty.backend,
      groups: [
        {
          key: 'operation api.unmatched',
          name: 'api.unmatched',
          feature: 'api',
          kind: 'operation',
          count: 2,
          failureRate: 1,
          failed: 2,
          cancelled: 0,
          notFound: 0,
          p50: 20,
          p95: 100,
        },
      ],
      failures: [
        {
          key: 'operation api.unmatched not_found',
          name: 'api.unmatched',
          feature: 'api',
          category: 'not_found',
          count: 2,
          at: start * 1_000,
          traceId,
        },
      ],
    },
  });
  const rows = host.querySelectorAll('[aria-labelledby="observability-failures"] li');

  expect(rows).toHaveLength(1);
  expect(rows[0].querySelector('code')?.textContent).toBe('api.unmatched');
  expect([...rows[0].querySelectorAll('span')].map((element) => element.textContent.trim())).toEqual([
    'Not found',
    '2 occurrences',
  ]);

  expect(rows[0].querySelector('time')?.getAttribute('datetime')).toBe('2026-12-16T19:45:00Z');
  expect(rows[0].querySelector('code:last-child')?.textContent).toBe(traceId);
});

it('shows the covered UTC range alongside the search limit warning', async () => {
  const host = await dashboard({ ...empty, state: 'ready', limited: true, coveredRange: { start, end } });
  const warning = host.querySelector('[role="status"]');

  expect(warning?.textContent).toContain('The query reached its search limit.');
  expect(warning?.textContent.replaceAll(/\s+/g, ' ')).toContain(
    'Covered range (UTC) Dec 16, 2026, 7:45:00 PM – Dec 16, 2026, 8:00:00 PM',
  );
});

it('explains when the limited search yielded no covered interval', async () => {
  const host = await dashboard({ ...empty, state: 'ready', limited: true, coveredRange: null });

  expect(host.querySelector('[role="status"]')?.textContent).toContain('No complete time interval is available.');
  expect(host.querySelector('app-observability-feature-charts')).toBeNull();
});
