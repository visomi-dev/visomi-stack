import { provideHttpClient, withInterceptors } from '@angular/common/http';
import type { ApplicationConfig } from '@angular/core';
import { ErrorHandler, mergeApplicationConfig } from '@angular/core';
import { provideServerRendering, withRoutes } from '@angular/ssr';

import { appConfig } from './app.config';

import { serverRoutes } from '@visomi-stack/web-angular/app/app.routes.server';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { ServerSession } from '@visomi-stack/web-angular/app/auth/session/server-session';
import { authInterceptor } from '@visomi-stack/web-angular/app/auth/session/interceptor';
import { ServerErrors } from '@visomi-stack/web-angular/app/observability/server-errors';

const serverConfig: ApplicationConfig = {
  providers: [
    provideServerRendering(withRoutes(serverRoutes)),
    ServerSession,
    ServerErrors,
    { provide: ErrorHandler, useExisting: ServerErrors },
    { provide: Session, useExisting: ServerSession },
    provideHttpClient(withInterceptors([authInterceptor])),
  ],
};

export const config = mergeApplicationConfig(appConfig, serverConfig);
