import { APP_BASE_HREF, DOCUMENT } from '@angular/common';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  ErrorHandler,
  inject,
  mergeApplicationConfig,
  provideBrowserGlobalErrorListeners,
  provideEnvironmentInitializer,
  type ApplicationConfig,
} from '@angular/core';

import { appConfig } from './app.config';

import { PushPreferences } from '@visomi-stack/web-angular/app/notifications/push-preferences';
import { authInterceptor } from '@visomi-stack/web-angular/app/auth/session/interceptor';
import { BrowserRealtimeSession } from '@visomi-stack/web-angular/app/auth/session/browser-realtime-session';
import { BrowserSession } from '@visomi-stack/web-angular/app/auth/session/browser-session';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { BrowserErrors } from '@visomi-stack/web-angular/app/observability/browser-errors';
import { BrowserRoutePerformance } from '@visomi-stack/web-angular/app/observability/browser-route-performance';
import { BrowserTelemetry } from '@visomi-stack/web-angular/app/observability/browser-telemetry';
import { provideInitialNavigationRender } from '@visomi-stack/web-angular/app/shared/initial-navigation-render';

const browserConfig: ApplicationConfig = {
  providers: [
    {
      provide: APP_BASE_HREF,
      useFactory: () => /^\/(?:app\/)?(?:en|es)\//.exec(inject(DOCUMENT).location?.pathname ?? '')?.[0] ?? '/en/',
    },
    BrowserSession,
    { provide: Session, useExisting: BrowserSession },
    BrowserRealtimeSession,
    BrowserErrors,
    { provide: ErrorHandler, useExisting: BrowserErrors },
    BrowserTelemetry,
    BrowserRoutePerformance,
    provideBrowserGlobalErrorListeners(),
    provideHttpClient(withInterceptors([authInterceptor])),
    provideInitialNavigationRender(),
    provideEnvironmentInitializer(() => {
      inject(PushPreferences);
      inject(BrowserTelemetry);
      inject(BrowserRoutePerformance);
    }),
  ],
};

export const config = mergeApplicationConfig(appConfig, browserConfig);
