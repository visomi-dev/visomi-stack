import { Component, inject, provideEnvironmentInitializer } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BrowserErrors } from './browser-errors';
import { BrowserRoutePerformance } from './browser-route-performance';
import { BROWSER_ERROR_REPORTER, BrowserTelemetry } from './browser-telemetry';

import { browserConsentKey, createBrowserConsent, createBrowserReporter } from '@visomi-stack/web-shared-observability';

@Component({ template: '' })
class Page {}

afterEach(() => {
  TestBed.resetTestingModule();
  history.replaceState(null, '', '/');
  localStorage.removeItem(browserConsentKey);
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('telemetry across joined routes', () => {
  it.each([false, true])('keeps the vault silent with a vault entry document = %s', async (firstVault) => {
    history.replaceState(null, '', firstVault ? '/app/en/vault' : '/app/en/home');
    localStorage.setItem(browserConsentKey, 'accept:0-0-0-1');
    const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (path) => {
      if (path === '/telemetry/config') {
        return Response.json({ token: 'synthetic-token', assets: [] });
      }

      if (path === '/telemetry/visits/config') {
        return Response.json({ enabled: true });
      }

      return new Response(null, { status: 202 });
    });
    const reporter = createBrowserReporter('web-app', window, createBrowserConsent(window), {
      paused: firstVault,
    });
    const insideVault = vi.fn(() => {
      const telemetry = inject(BrowserTelemetry);

      expect(reporter.paused).toBe(true);
      expect(telemetry.timer()).toBeUndefined();
      telemetry.usage('app_opened');
      telemetry.sessionAuthenticated(true);
      inject(BrowserErrors).handleError(new TypeError('synthetic-vault-error'));
      window.dispatchEvent(new ErrorEvent('error', { error: new RangeError('synthetic-vault-failure') }));

      return true;
    });

    TestBed.configureTestingModule({
      providers: [
        { provide: BROWSER_ERROR_REPORTER, useValue: reporter },
        BrowserTelemetry,
        BrowserErrors,
        BrowserRoutePerformance,
        provideRouter([
          { path: 'home', component: Page },
          { path: 'account', component: Page },
          { path: 'vault', component: Page, canActivate: [insideVault] },
        ]),
        provideEnvironmentInitializer(() => {
          inject(BrowserTelemetry);
          inject(BrowserRoutePerformance);
        }),
      ],
    });

    await RouterTestingHarness.create(firstVault ? '/vault' : '/account');

    const router = TestBed.inject(Router);
    const telemetry = TestBed.inject(BrowserTelemetry);
    const timer = telemetry.timer();

    if (!firstVault) {
      await vi.waitFor(() =>
        expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/telemetry/activity'))).toBe(true),
      );

      await reporter.performanceReady;

      fetch.mockClear();
      history.replaceState(null, '', '/app/en/vault');

      await router.navigateByUrl('/vault');
    }

    expect(insideVault).toHaveBeenCalledOnce();
    expect(sessionStorage.length).toBe(0);
    expect(reporter.pending()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();

    history.replaceState(null, '', '/app/en/home');

    await router.navigateByUrl('/home');

    expect(reporter.paused).toBe(false);

    await reporter.performanceReady;

    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/telemetry/activity'))).toBe(true),
    );

    fetch.mockClear();

    await timer?.({ kind: 'flow', flow: 'signin_google', outcome: 'success' });

    expect(fetch).not.toHaveBeenCalled();
    expect(reporter.pending()).toEqual([]);
  });
});
