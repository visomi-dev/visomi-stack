import { randomBytes, randomUUID } from 'node:crypto';

import type { BrowserContext, Page, Worker } from '@playwright/test';
import { readMailCode } from '@visomi-stack/dev-testing';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';
import { localSingleWebOrigin, localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';
import { generateVAPIDKeys } from 'web-push';

import { expect, isolatedPool, logout, openAccount, password, signup, test, vaultPage } from './support/fixtures';

const api = '/api/notifications/push';
const preferenceName = 'Notifications on this device';
const notifications = vaultPage('/en/notifications');
const origin = new URL(notifications).origin;
const single = process.env['E2E_AUTH'] === 'single';
const scope = new URL(single ? '/app/en/' : '/en/', origin).href;
const activityUrl = single ? vaultPage('/en/').replace(/\/$/, '') : vaultPage('/en/');
const { ports } = resolvePorts();
const disabledOrigin = single
  ? localSingleWebOrigin(ports.e2eAuthSingleWithoutSecret).SITE_ORIGIN
  : localWebOrigins(ports.e2eAuthGoogle).VAULT_ORIGIN;
const notificationsReturnTo = single ? '/vault/notifications' : '/notifications';

// Playwright's default headless shell denies service worker notifications even after grantPermissions.
test.use({ serviceWorkers: 'allow', channel: 'chromium' });
test.describe.configure({ mode: 'parallel' });

async function fakePush(context: BrowserContext, permission: NotificationPermission) {
  const syntheticEndpoint = `https://fcm.googleapis.com/push/${randomUUID()}`;
  const syntheticKeys = { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') };

  await context.addInitScript(
    ({ initial, endpoint, keys }) => {
      if (typeof Notification === 'undefined' || typeof ServiceWorkerRegistration === 'undefined') {
        return;
      }

      const makeSubscription = (url: string) => ({
        endpoint: url,
        options: { applicationServerKey: null },
        toJSON: () => ({ endpoint: url, keys }),
        unsubscribe: async () => {
          localStorage.removeItem('synthetic-push');

          return true;
        },
      });

      Object.defineProperty(Notification, 'permission', {
        configurable: true,
        get: () => localStorage.getItem('synthetic-push-permission') ?? initial,
      });
      Object.defineProperty(Notification, 'requestPermission', {
        configurable: true,
        value: async () => {
          localStorage.setItem(
            'synthetic-push-prompts',
            String(Number(localStorage.getItem('synthetic-push-prompts')) + 1),
          );
          localStorage.setItem('synthetic-push-permission', 'granted');

          return 'granted';
        },
      });
      Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
        configurable: true,
        get: () => ({
          getSubscription: async () => {
            const url = localStorage.getItem('synthetic-push');

            return url ? makeSubscription(url) : null;
          },
          subscribe: async () => {
            localStorage.setItem('synthetic-push', endpoint);

            return makeSubscription(endpoint);
          },
        }),
      });
    },
    { initial: permission, endpoint: syntheticEndpoint, keys: syntheticKeys },
  );

  return syntheticEndpoint;
}

async function preference(page: Page) {
  await page.goto(notifications);

  return page.getByRole('switch', { name: preferenceName });
}

async function notificationsMenuLink(page: Page) {
  const menu = await openAccount(page);

  return menu.getByRole('link', { name: 'Notifications', exact: true });
}

async function openNotifications(page: Page) {
  if (!single) {
    const appLink = await notificationsMenuLink(page);

    await expect(appLink).toHaveCount(0);

    await page.goto(vaultPage('/en/'));
  }

  const link = await notificationsMenuLink(page);

  await link.click();

  await expect(page).toHaveURL(notifications);

  await expect(link).toBeHidden();

  const current = await notificationsMenuLink(page);

  await expect(current).toHaveAttribute('aria-current', 'page');

  await current.click();
}

async function subscriptions(endpoint: string) {
  const db = await isolatedPool();

  try {
    const { rows } = await db.query<{ email: string }>(
      `SELECT email FROM notification_push_subscriptions
       JOIN auth_users ON auth_users.id = notification_push_subscriptions.user_id
       WHERE endpoint = $1`,
      [endpoint],
    );

    return rows.map(({ email }) => email);
  } finally {
    await db.end();
  }
}

test(
  'requests permission by gesture and shows an expired test subscription',
  { tag: '@push' },
  async ({ page, context }) => {
    const endpoint = await fakePush(context, 'default');
    const email = await signup(page);

    await openNotifications(page);

    await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeVisible();

    const toggle = page.getByRole('switch', { name: preferenceName });

    await expect(toggle).toBeEnabled();

    await expect(toggle).not.toBeChecked();

    const registrationCount = await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();

      return registrations.length;
    });

    expect(registrationCount).toBe(0);

    await expect(page.locator('head link[rel="manifest"]')).toHaveAttribute(
      'href',
      new URL('push.webmanifest', scope).pathname,
    );

    await expect(page.locator('head link[rel="apple-touch-icon"]')).toHaveAttribute(
      'href',
      new URL('brand/push-192.png', scope).pathname,
    );

    const manifest = await page.request.get(`${scope}push.webmanifest`);
    const metadata = await manifest.json();
    const script = await page.request.get(`${scope}push-worker.js`);
    const configuration = await page.request.get(`${scope}push-config.js`);

    expect(manifest.ok()).toBe(true);
    expect(configuration.ok()).toBe(true);
    expect(metadata).toMatchObject({
      name: 'Visomi Stack',
      display: 'standalone',
      start_url: new URL(notifications).pathname,
      icons: expect.arrayContaining([expect.objectContaining({ sizes: '192x192', type: 'image/png' })]),
    });
    expect(script.headers()['cache-control']).toBe('no-cache');

    const initialPrompts = await page.evaluate(() => localStorage.getItem('synthetic-push-prompts'));

    expect(initialPrompts).toBeNull();

    await toggle.click();

    await expect(toggle).toBeChecked();

    const prompts = await page.evaluate(() => localStorage.getItem('synthetic-push-prompts'));

    expect(prompts).toBe('1');

    await expect.poll(() => subscriptions(endpoint)).toEqual([email]);

    // Provider expiry is covered by the API integration spec. Here the browser consumes its response.
    await page.route(`**${api}/test`, (route) => route.fulfill({ status: 410, json: { error: 'push_expired' } }));

    await page.getByRole('button', { name: 'Send a test notification' }).click();

    await expect(toggle).not.toBeChecked();

    await expect(page.getByText('This subscription expired.', { exact: false })).toBeVisible();

    await expect.poll(() => page.evaluate(() => localStorage.getItem('synthetic-push'))).toBeNull();
  },
);

test('shows permission recovery and iPhone Home Screen instructions', { tag: '@push' }, async ({ page, context }) => {
  await fakePush(context, 'denied');

  await signup(page);

  const toggle = await preference(page);

  await expect(toggle).toBeDisabled();

  await expect(page.getByText('Notifications are blocked.', { exact: false })).toBeVisible();

  const initialPrompts = await page.evaluate(() => localStorage.getItem('synthetic-push-prompts'));

  expect(initialPrompts).toBeNull();

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone) Version/18 Safari/605.1.15' });
  });

  await page.reload();

  await expect(toggle).toHaveCount(0);

  await expect(page.getByText('In Safari, tap Share', { exact: false })).toBeVisible();
});

test(
  'takes over a browser endpoint and clears it on logout and revocation',
  { tag: '@push' },
  async ({ page, context }) => {
    const endpoint = await fakePush(context, 'granted');
    const first = await signup(page);
    const toggle = await preference(page);

    await toggle.click();

    await expect(toggle).toBeChecked();

    await expect.poll(() => subscriptions(endpoint)).toEqual([first]);

    await context.clearCookies();

    const second = await signup(page);

    await preference(page);

    await expect(toggle).toBeEnabled();

    await expect(toggle).not.toBeChecked();

    await toggle.click();

    await expect(toggle).toBeChecked();

    await expect.poll(() => subscriptions(endpoint)).toEqual([second]);

    await logout(page);

    await expect.poll(() => subscriptions(endpoint)).toEqual([]);

    await signup(page);

    await preference(page);

    await toggle.click();

    await expect(toggle).toBeChecked();

    const db = await isolatedPool();

    try {
      await db.query(
        `UPDATE auth_sessions SET revoked_at = now(), expire = now(), sess = '{}'::jsonb
       WHERE sid IN (SELECT session_id FROM notification_push_subscriptions WHERE endpoint = $1)`,
        [endpoint],
      );

      await expect.poll(() => subscriptions(endpoint)).toEqual([]);

      await page.reload();

      await expect(toggle).toHaveCount(0);
    } finally {
      await db.end();
    }
  },
);

async function clickNotification(worker: Worker) {
  await worker.evaluate(async () => {
    const service = globalThis as unknown as EventTarget & {
      registration: ServiceWorkerRegistration;
      NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
    };
    const [notification] = await service.registration.getNotifications({ tag: 'activity' });

    if (!notification) {
      throw new Error('Activity notification is missing');
    }

    let pending: Promise<void> | undefined;
    const click = new service.NotificationEvent('notificationclick', { notification });

    // A synthetic click cannot extend the worker lifetime. Await the handler's work directly.
    Object.defineProperty(click, 'waitUntil', {
      value: (work: Promise<void>) => {
        pending = work;
      },
    });
    service.dispatchEvent(click);

    if (!pending) {
      throw new Error('Notification click did not schedule navigation');
    }

    await pending;
  });
}

test('opens an activity notification in the current document', { tag: '@push' }, async ({ page, context }) => {
  await fakePush(context, 'granted');

  await context.grantPermissions(['notifications'], { origin });

  const cdp = await context.newCDPSession(page);
  let registrationId: string | undefined;

  cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    registrationId =
      registrations.find((registration) => registration.scopeURL === scope)?.registrationId ?? registrationId;
  });

  await cdp.send('ServiceWorker.enable');

  await signup(page);

  const toggle = await preference(page);

  await toggle.click();

  await expect(toggle).toBeChecked();

  await expect.poll(() => registrationId).toBeDefined();

  await page.locator('html').evaluate((html) => html.setAttribute('data-push-document', 'original'));

  const workerUrl = `${scope}push-worker.js`;
  const isPushWorker = (candidate: Worker) => candidate.url() === workerUrl;
  const worker = await (context.serviceWorkers().find(isPushWorker) ??
    context.waitForEvent('serviceworker', isPushWorker));

  type PushWorkerGlobal = {
    registration: ServiceWorkerRegistration;
    notificationShown: Promise<void>;
  };

  await worker.evaluate(() => {
    const service = globalThis as unknown as PushWorkerGlobal;
    const { registration } = service;
    const showNotification = registration.showNotification.bind(registration);

    service.notificationShown = new Promise<void>((resolve) => {
      registration.showNotification = (...args) => {
        const shown = showNotification(...args);

        resolve(shown);

        return shown;
      };
    });
  });

  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin,
    registrationId: registrationId!,
    data: JSON.stringify({ v: 1, kind: 'activity' }),
  });

  const bodies = await worker.evaluate(async () => {
    const { registration, notificationShown } = globalThis as unknown as PushWorkerGlobal;

    // Querying Chromium's notifications can interfere with an in-flight showNotification call.
    await notificationShown;

    const notices = await registration.getNotifications({ tag: 'activity' });

    return notices.map(({ body }) => body);
  });

  expect(bodies).toContain('You have new activity');

  await clickNotification(worker);

  await expect(page).toHaveURL(activityUrl);

  await expect(page.locator('html')).toHaveAttribute('data-push-document', 'original');

  await cdp.detach();
});

test(
  'hides the switch and reports unavailability on the unconfigured gateway',
  { tag: '@push' },
  async ({ page, context }) => {
    await fakePush(context, 'granted');

    const email = await signup(page);
    const disabledNotifications = new URL(new URL(notifications).pathname, disabledOrigin).href;

    await context.clearCookies();

    await page.goto(disabledNotifications);

    await page.getByRole('link', { name: 'Use a password', exact: true }).click();

    await expect(page).toHaveURL(
      (url) => url.pathname.endsWith('/sign-in/password') && url.searchParams.get('returnTo') === notificationsReturnTo,
    );

    await page.getByLabel('Email address', { exact: true }).fill(email);

    await page.getByLabel('Password', { exact: true }).fill(password);

    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Confirm your sign-in', exact: true })).toBeVisible();

    const code = await readMailCode(email, 'Confirm your sign-in');
    const [unavailable] = await Promise.all([
      page.waitForResponse(
        (response) => response.url() === disabledOrigin + api && response.request().method() === 'GET',
      ),
      page.getByLabel('Verification code', { exact: true }).fill(code),
    ]);

    await expect(page).toHaveURL(disabledNotifications);

    expect(unavailable.status()).toBe(503);

    await expect(page.getByRole('switch', { name: preferenceName })).toHaveCount(0);

    await expect(page.getByRole('status').filter({ hasText: 'Notifications are not available here.' })).toBeVisible();

    const link = await notificationsMenuLink(page);

    await expect(link).toHaveCount(0);

    await expect(page.locator('head link[rel="manifest"], head link[rel="apple-touch-icon"]')).toHaveCount(0);

    const disabledScope = new URL(new URL(scope).pathname, disabledOrigin);
    const [manifest, configuration] = await Promise.all([
      page.request.get(new URL('push.webmanifest', disabledScope).href),
      page.request.get(new URL('push-config.js', disabledScope).href),
    ]);

    expect(manifest.status()).toBe(404);
    expect(configuration.status()).toBe(404);
  },
);
