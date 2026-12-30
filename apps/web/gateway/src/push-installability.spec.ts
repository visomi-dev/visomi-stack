import { Router } from 'express';
import { expect, it, vi } from 'vitest';

import type { ApiModule } from './api-module';
import { createGatewayApp } from './app';
import type { ApplicationModule } from './application-module';

const createApplication: ApplicationModule['createApp'] = () => Router();
const site = 'https://site.example.test';

it.each([true, false, undefined])('forwards API Web Push availability (%s) to the owning surface', (availability) => {
  const api: ApiModule = {
    createApp: () => Object.assign(Router(), { webPushEnabled: availability }),
    authConfig: vi.fn(),
    createAuthentication: vi.fn(),
  };
  const application = { createApp: vi.fn(createApplication), clientDirectory: '/synthetic/app/browser' };
  const vaultApplication = { createApp: vi.fn(createApplication), clientDirectory: '/synthetic/vault/browser' };

  createGatewayApp({ api, application, origins: { mode: 'single', site } });

  expect(application.createApp).toHaveBeenLastCalledWith(
    expect.objectContaining({ webPushEnabled: availability === true }),
  );

  createGatewayApp({
    api,
    application,
    vaultApplication,
    origins: {
      mode: 'split',
      site,
      auth: 'https://auth.example.test',
      app: 'https://app.example.test',
      vault: 'https://vault.example.test',
    },
  });

  expect(application.createApp).toHaveBeenLastCalledWith(expect.objectContaining({ webPushEnabled: false }));
  expect(vaultApplication.createApp).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ webPushEnabled: availability === true }),
  );
});
