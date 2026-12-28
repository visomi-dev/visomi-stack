import { LocationStrategy, PathLocationStrategy, PlatformLocation } from '@angular/common';
import { REQUEST, inject, ErrorHandler, mergeApplicationConfig } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import type { ApplicationConfig } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';

import { appConfig } from './app.config';

import { applicationMount } from '@visomi-stack/web-shared-observability';
import { serverRoutes } from '@visomi-stack/web-angular/app/app.routes.server';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { ServerSession } from '@visomi-stack/web-angular/app/auth/session/server-session';
import { authInterceptor } from '@visomi-stack/web-angular/app/auth/session/interceptor';
import { ServerErrors } from '@visomi-stack/web-angular/app/observability/server-errors';

// The engine sees the locale first. Angular links and history use the public mount.
class MountedLocation extends PathLocationStrategy {
  override path(includeHash?: boolean): string {
    const path = super.path(includeHash);

    return path.startsWith(`${applicationMount}/`) ? path : applicationMount + path;
  }
}

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    {
      provide: LocationStrategy,
      useFactory: () => {
        const platform = inject(PlatformLocation);
        const prefix = inject(REQUEST)?.headers.get('x-forwarded-prefix');

        return prefix === applicationMount
          ? new MountedLocation(platform, applicationMount + platform.getBaseHrefFromDOM())
          : new PathLocationStrategy(platform);
      },
    },
    ServerSession,
    { provide: Session, useExisting: ServerSession },
    ServerErrors,
    { provide: ErrorHandler, useExisting: ServerErrors },
    provideHttpClient(withInterceptors([authInterceptor])),
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
