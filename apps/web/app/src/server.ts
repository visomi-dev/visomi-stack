import { resolve } from 'node:path';

import { createNodeRequestHandler } from '@angular/ssr/node';

import { pushAssets } from '@visomi-stack/web-angular/push-assets';
import { createAngularApp } from '@visomi-stack/web-angular/server';

export const clientDirectory = resolve(import.meta.dirname, '../browser');

export function createApp(options?: Parameters<typeof createAngularApp>[2]) {
  return createAngularApp(clientDirectory, 'app', {
    ...options,
    pushAssets:
      options?.origins?.mode === 'single'
        ? pushAssets({ single: true, enabled: options.webPushEnabled === true })
        : undefined,
  });
}

let defaultApp: Parameters<typeof createNodeRequestHandler>[0] | undefined;

export const reqHandler = createNodeRequestHandler((request, response, next) => {
  defaultApp ??= createApp();

  return defaultApp(request, response, next);
});
