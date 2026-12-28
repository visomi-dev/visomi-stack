import '@visomi-stack/web-angular/app/strict-csp';

import { bootstrapApplication } from '@angular/platform-browser';
import { isDevMode } from '@angular/core';

import { config } from './app/app.config.browser';

import { App } from '@visomi-stack/web-angular/app/app';
import { BROWSER_ERROR_REPORTER } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import {
  createBrowserConsent,
  createBrowserReporter,
  isMountedVaultPath,
} from '@visomi-stack/web-shared-observability';

const reporter = createBrowserReporter('web-app', window, createBrowserConsent(window), {
  globalErrors: false,
  paused: isMountedVaultPath(window.location.pathname),
});

bootstrapApplication(App, {
  ...config,
  providers: [...config.providers, { provide: BROWSER_ERROR_REPORTER, useValue: reporter }],
}).catch((error: unknown) => {
  if (!reporter.paused && isDevMode()) {
    console.error(error);
  }

  void Promise.resolve(reporter.report('startup_failed', error)).finally(() => reporter.stop());
});
