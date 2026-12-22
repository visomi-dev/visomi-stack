import { APP_BASE_HREF } from '@angular/common';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { mergeApplicationConfig, type ApplicationConfig } from '@angular/core';

import { appConfig } from './app.config';

import { authInterceptor } from '@visomi-stack/web-angular/app/auth/session/interceptor';
import { BrowserRealtimeSession } from '@visomi-stack/web-angular/app/auth/session/browser-realtime-session';
import { BrowserSession } from '@visomi-stack/web-angular/app/auth/session/browser-session';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { provideInitialNavigationRender } from '@visomi-stack/web-angular/app/shared/initial-navigation-render';

const baseHref = () => /^\/(?:en|es)\//.exec(globalThis.location?.pathname ?? '')?.[0] ?? '/en/';

const browserConfig: ApplicationConfig = {
  providers: [
    {
      provide: APP_BASE_HREF,
      useFactory: baseHref,
    },
    BrowserSession,
    { provide: Session, useExisting: BrowserSession },
    BrowserRealtimeSession,
    provideHttpClient(withInterceptors([authInterceptor])),
    provideInitialNavigationRender(),
  ],
};

export const config = mergeApplicationConfig(appConfig, browserConfig);
