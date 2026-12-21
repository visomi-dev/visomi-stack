import { resolve } from 'node:path';

import { createNodeRequestHandler } from '@angular/ssr/node';

import { createAngularApp } from '@visomi-stack/web-angular/server';

export const clientDirectory = resolve(import.meta.dirname, '../browser');

export function createApp(options?: Parameters<typeof createAngularApp>[2]) {
  return createAngularApp(clientDirectory, 'vault', options);
}

let defaultApp: Parameters<typeof createNodeRequestHandler>[0] | undefined;

export const reqHandler = createNodeRequestHandler((request, response, next) => {
  defaultApp ??= createApp();

  return defaultApp(request, response, next);
});
