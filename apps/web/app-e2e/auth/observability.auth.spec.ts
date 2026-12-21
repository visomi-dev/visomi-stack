import { syntheticFailureTraceId, syntheticTraceMarker } from '@visomi-stack/dev-testing';

import { expect, observeBrowserActivities, setAccountRole, signup, test } from './support/fixtures';

import { browserPrivacyCopy } from '@visomi-stack/web-shared-observability';

const api = '/api/admin/observability';
const pagePath = '/app/en/admin/observability';
const area = { tag: '@observability' };

test('shows private telemetry to an admin in the desktop and mobile shell', area, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });

  const email = await signup(page);

  await setAccountRole(email, 'admin');

  await page.reload();

  await page.getByRole('link', { name: 'Observability', exact: true }).click();

  await expect(page).toHaveURL(pagePath);

  await expect(page.getByRole('heading', { name: 'Observability', exact: true, level: 1 })).toBeVisible();

  await expect(page.getByRole('img', { name: 'Authentication Volume' })).toBeVisible();

  await expect(page.getByRole('img', { name: 'Observability Volume' })).toBeVisible();

  await expect(page.getByRole('img', { name: 'Observability Failure rate' })).toBeVisible();

  await expect(page.getByRole('img', { name: 'Observability Latency (ms)' })).toBeVisible();

  const backend = page.getByRole('table', { name: 'Backend operations' });
  const website = backend.getByRole('row', { name: /site\.page/ });
  const apiOperation = backend.getByRole('row', { name: /api\.unmatched/ });

  await expect(website.locator('td[headers*="not-found"]')).toHaveText(/\b2\s*$/);

  await expect(website.locator('td[headers*="-rate"]')).toHaveText(/—/);

  await expect(apiOperation.locator('td[headers*="-rate"]')).toHaveText(/100%/);

  await expect(backend.getByRole('columnheader', { name: 'Not found' })).toBeAttached();

  const failures = page.getByRole('region', { name: 'Recent failures' });
  const apiFailure = failures.getByRole('listitem').filter({ hasText: 'api.unmatched' });

  await expect(apiFailure).toHaveCount(1);

  await expect(apiFailure).toContainText('Not found');

  await expect(apiFailure).toContainText('2 occurrences');

  await expect(apiFailure.getByText('1'.repeat(32), { exact: true })).toBeVisible();

  await expect(failures).not.toContainText('site.page');

  const feature = page.getByRole('combobox', { name: 'Feature', exact: true });

  await feature.selectOption('observability');

  const drilldown = page.getByRole('combobox', { name: 'Operation', exact: true });

  await expect(drilldown.getByRole('option', { name: 'observability.example' })).toBeAttached();

  await drilldown.selectOption('observability.example');

  await page.getByRole('combobox', { name: 'Time window' }).selectOption('1h');

  await expect(drilldown).toHaveValue('observability.example');

  const operation = page.getByRole('row', { name: /observability\.example/ });

  await expect(operation.getByRole('cell', { name: '50%', exact: true })).toBeVisible();

  await expect(operation.getByRole('cell', { name: '20', exact: true })).toBeVisible();

  await expect(operation.getByRole('cell', { name: '100', exact: true })).toBeVisible();

  await expect(page.getByRole('img', { name: 'Authentication Volume' })).toHaveCount(0);

  const chartData = page.getByText('View chart data by bucket (UTC)', { exact: true });

  await chartData.focus();

  await chartData.press('Enter');

  await expect(chartData).toBeFocused();

  const buckets = page.getByRole('table', { name: /Observability View chart data/ });

  await expect(buckets.getByRole('row')).toHaveCount(13);

  await expect(buckets.getByRole('cell', { name: '50%', exact: true })).toBeVisible();

  await expect(
    page.getByRole('region', { name: 'Browser usage' }).getByRole('row', { name: /telemetry_example/ }),
  ).toBeVisible();

  await expect(page.getByText(syntheticFailureTraceId, { exact: true })).toBeVisible();

  await expect(page.locator('main')).not.toContainText(syntheticTraceMarker);

  const attempts: string[] = [];

  page.on('request', (request) => {
    if (request.url().includes('/telemetry/activity')) {
      attempts.push(request.url());
    }
  });

  const run = page.getByRole('button', { name: 'Run example', exact: true });
  const initialSize = await run.boundingBox();
  let complete!: () => void;
  const runGate = new Promise<void>((resolve) => {
    complete = resolve;
  });

  await page.route(`**${api}/example`, async (route) => {
    await runGate;

    await route.continue();
  });

  try {
    await run.click();

    await expect(run).toBeFocused();

    await expect(run).toHaveAttribute('aria-busy', 'true');

    await expect(run).toHaveAttribute('data-busy-spinner', 'true');

    const busySize = await run.boundingBox();

    expect(busySize?.width).toBe(initialSize?.width);
  } finally {
    complete();
  }

  await expect(page.getByText('Example completed.', { exact: true })).toBeVisible();

  expect(attempts).toEqual([]);

  const activities = await observeBrowserActivities(page);

  await page.setViewportSize({ width: 375, height: 812 });

  await page.emulateMedia({ colorScheme: 'dark' });

  const rendered = await page.goto('/app/es/admin/observability');

  expect(rendered?.headers()['cache-control']).toBe('private, no-store');

  await expect(page.getByRole('heading', { name: 'Observabilidad', exact: true, level: 1 })).toBeVisible();

  await expect(page.locator('app-root')).toHaveClass(/\bdark\b/);

  const backendTable = page.getByRole('table', { name: 'Operaciones del servidor' });

  await expect(backendTable).toBeVisible();

  await expect(backendTable.getByRole('columnheader', { name: 'Tasa de fallas' })).toBeAttached();

  await expect(backendTable.getByRole('columnheader', { name: 'No encontrados' })).toBeAttached();

  const localizedFailure = page
    .getByRole('region', { name: 'Fallas recientes' })
    .getByRole('listitem')
    .filter({ hasText: 'api.unmatched' });

  await expect(localizedFailure).toContainText('No encontrado');

  await expect(localizedFailure).toContainText('2 ocurrencias');

  await expect(page.getByRole('img', { name: 'Observabilidad Latencia (ms)' })).toBeVisible();

  const width = await page.evaluate(() => document.documentElement.scrollWidth);

  expect(width).toBe(375);

  await page.getByRole('button', { name: 'Ejecutar ejemplo', exact: true }).click();

  await expect
    .poll(() => activities)
    .toEqual([{ kind: 'flow', flow: 'telemetry_example', outcome: 'success', durationMs: expect.any(Number) }]);

  await page.getByRole('button', { name: 'Menú', exact: true }).click();

  await expect(
    page.locator('#mobile-navigation').getByRole('link', { name: 'Observabilidad', exact: true }),
  ).toBeVisible();
});

test('hides the route from regular users and denies access after revocation', area, async ({ page }) => {
  const email = await signup(page);

  await expect(page.getByRole('link', { name: 'Observability', exact: true })).toHaveCount(0);

  const denied = await page.request.get(api);

  expect(denied.status()).toBe(403);
  expect(denied.headers()['cache-control']).toBe('private, no-store');
  const rendered = await page.goto(pagePath);

  expect(rendered?.status()).toBe(404);

  await expect(page.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible();

  await setAccountRole(email, 'admin');

  await page.reload();

  await expect(page.getByRole('heading', { name: 'Recent failures', exact: true })).toBeVisible();

  await setAccountRole(email, 'user');

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();

  await expect(
    page.getByText('Access to observability is restricted to administrators.', { exact: true }),
  ).toBeVisible();

  await expect(page.getByText(syntheticFailureTraceId, { exact: true })).toHaveCount(0);

  await expect(page.getByRole('link', { name: 'Observability', exact: true })).toHaveCount(0);
});

test('shows disabled, partial coverage, empty and query failure states', area, async ({ page }) => {
  const email = await signup(page);

  await setAccountRole(email, 'admin');

  const snapshots = /\/api\/admin\/observability(?:\?|$)/;

  await page.route(snapshots, (route) => route.fulfill({ json: { state: 'disabled' } }));

  await page.goto(pagePath);

  await expect(page.getByRole('status').filter({ hasText: 'Jaeger querying is disabled.' })).toBeVisible();

  await page.unroute(snapshots);

  await page.route(snapshots, (route) =>
    route.fulfill({
      json: {
        state: 'ready',
        limited: true,
        coveredRange: { start: Date.UTC(2026, 11, 16, 19, 45), end: Date.UTC(2026, 11, 16, 20) },
        backend: { groups: [], failures: [], operations: [], series: [] },
        usage: { groups: [], failures: [] },
      },
    }),
  );

  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });

  await refresh.click();

  const coverage = page.getByRole('status').filter({ hasText: 'The query reached its search limit.' });

  await expect(coverage).toContainText('Covered range (UTC) Dec 16, 2026, 7:45:00 PM – Dec 16, 2026, 8:00:00 PM');

  await expect(page.getByText('No matching backend traces in this window.')).toBeVisible();

  await expect(page.getByText('No matching browser activity in this window.')).toBeVisible();

  await page.goto('/app/es/admin/observability');

  await expect(
    page.getByRole('status').filter({ hasText: 'La consulta alcanzó el límite de búsqueda.' }),
  ).toContainText(/Periodo cubierto \(UTC\).*19:45:00.*20:00:00/);

  await page.unroute(snapshots);

  await page.route(snapshots, (route) => route.fulfill({ status: 502, json: { state: 'query_error' } }));

  await page.getByRole('button', { name: 'Actualizar', exact: true }).click();

  await expect(page.getByRole('alert').filter({ hasText: 'La consulta a Jaeger falló.' })).toBeVisible();
});

test(
  'sends a feature event only while browser diagnostics consent is granted',
  { tag: ['@observability', '@consent'] },
  async ({ page, context }) => {
    const events: unknown[] = [];
    const copy = browserPrivacyCopy.en;
    const email = await signup(page);

    await setAccountRole(email, 'admin');

    page.on('request', (request) => {
      if (request.url().endsWith('/telemetry/activity') && request.postDataJSON()?.event === 'observability_opened') {
        events.push(request.postDataJSON());
      }
    });

    await page.goto(pagePath);

    await expect(page.getByRole('heading', { name: 'Backend debugging' })).toBeVisible();

    expect(events).toEqual([]);

    const settings = await context.newPage();

    await settings.goto('/app/en/privacy/settings');

    await settings.getByRole('button', { name: copy.accept, exact: true }).click();

    await expect(settings.getByText(copy.on, { exact: true })).toBeVisible();

    const sent = page.waitForResponse(
      (response) =>
        response.url().endsWith('/telemetry/activity') &&
        response.request().postDataJSON()?.event === 'observability_opened',
    );

    await page.reload();

    const response = await sent;

    expect(response.status()).toBe(202);
    expect(events).toEqual([{ kind: 'usage', event: 'observability_opened' }]);

    await settings.getByRole('button', { name: copy.reject, exact: true }).click();

    await expect(settings.getByText(copy.off, { exact: true })).toBeVisible();

    await page.reload();

    await expect(page.getByRole('heading', { name: 'Backend debugging' })).toBeVisible();

    await page.getByRole('button', { name: 'Run example', exact: true }).click();

    await expect(page.getByText('Example completed.', { exact: true })).toBeVisible();

    expect(events).toHaveLength(1);
  },
);
