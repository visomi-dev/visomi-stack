import { randomBytes, randomUUID } from 'node:crypto';

import { authSchema, notificationSchema, persistenceSchema, vaultSchema } from '@visomi-stack/backend-db';
import type { PushSender } from '@visomi-stack/backend-shared/web-push';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';

import { PushNotifications } from '../../src/notifications/service';

import { authenticationFixture } from './support/auth';

const config = { ...generateVAPIDKeys(), subject: 'mailto:push@example.test' };
const send = vi.fn<PushSender>().mockResolvedValue(201);
const fixture = authenticationFixture({}, { push: { config, send } });
const { pushSubscriptions } = notificationSchema;

type Browser = Awaited<ReturnType<typeof fixture.client>>;

function registration() {
  return {
    endpoint: `https://fcm.googleapis.com/push/${randomUUID()}`,
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
    locale: 'en',
  };
}

function call(browser: Browser, method: string, body?: unknown, suffix = '', headers?: Record<string, string>) {
  return browser.call(method, `/notifications/push${suffix}`, body, headers, '');
}

it('enforces full sessions, origin, CSRF and the test budget and removes expired subscriptions', async () => {
  const { browser } = await fixture.signup();
  const input = registration();

  const anonymous = await fixture.client();

  await expect(call(anonymous, 'GET')).resolves.toMatchObject({ status: 401 });

  await expect(call(browser, 'GET')).resolves.toMatchObject({
    data: { publicKey: config.publicKey, subscription: null },
  });

  await expect(call(browser, 'PUT', input, '', { origin: 'https://foreign.example.test' })).resolves.toMatchObject({
    status: 403,
  });

  await expect(call(browser, 'PUT', input, '', { 'x-csrf-token': '' })).resolves.toMatchObject({ status: 403 });

  await expect(call(browser, 'PUT', { ...input, endpoint: 'https://example.test' })).resolves.toMatchObject({
    status: 400,
  });

  await expect(call(browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  await expect(call(browser, 'POST', {}, '/test')).resolves.toMatchObject({ status: 204 });

  expect(send).toHaveBeenLastCalledWith(config, { endpoint: input.endpoint, keys: input.keys }, 'test');

  send.mockResolvedValueOnce(410);

  await expect(call(browser, 'POST', {}, '/test')).resolves.toMatchObject({
    status: 410,
    data: { error: 'push_expired' },
  });

  await expect(call(browser, 'GET')).resolves.toMatchObject({ data: { subscription: null } });

  await expect(call(browser, 'POST', {}, '/test')).resolves.toMatchObject({ status: 429 });
});

it('transfers the same browser endpoint and deletes only the signed-out session’s registration', async () => {
  const first = await fixture.signup();
  const second = await fixture.signup();
  const input = registration();

  await expect(call(first.browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  await expect(call(second.browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  await expect(call(first.browser, 'GET')).resolves.toMatchObject({ data: { subscription: null } });

  await expect(first.browser.call('POST', '/logout', {})).resolves.toMatchObject({ status: 204 });

  await expect(call(second.browser, 'GET')).resolves.toMatchObject({
    data: { subscription: { endpoint: input.endpoint } },
  });

  await expect(second.browser.call('POST', '/logout', {})).resolves.toMatchObject({ status: 204 });

  await expect(
    fixture.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint)),
  ).resolves.toEqual([]);
});

it('requires a live owned device and removes its registration when the device is revoked', async () => {
  const account = await fixture.signup();
  const other = await fixture.signup();
  const tenantId = randomUUID();
  const deviceId = randomUUID();
  const { tenants, scopes, memberships } = persistenceSchema;
  const { keyScopes, keyDevices } = vaultSchema;
  const domain = 'private-resources';

  await fixture.db.insert(tenants).values({ id: tenantId, product: 'example', policyHash: 'synthetic' });

  await fixture.db.insert(scopes).values({ id: tenantId, tenantId, kind: 'tenant' });

  await fixture.db.insert(memberships).values({ tenantId, userId: account.userId, owner: true });

  await fixture.db.insert(keyScopes).values({ tenantId, scopeId: tenantId, domain });

  await fixture.db.insert(keyDevices).values({
    tenantId,
    scopeId: tenantId,
    domain,
    id: deviceId,
    ownerId: account.userId,
    signing: 'synthetic-signing',
    encryption: 'synthetic-encryption',
  });

  const input = { ...registration(), vaultDeviceId: deviceId };

  await expect(call(other.browser, 'PUT', input)).resolves.toMatchObject({ status: 403 });

  await expect(call(account.browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  await fixture.db.update(keyDevices).set({ revokedAt: new Date() }).where(eq(keyDevices.id, deviceId));

  await expect(call(account.browser, 'GET')).resolves.toMatchObject({ data: { subscription: null } });

  await expect(call(account.browser, 'PUT', input)).resolves.toMatchObject({ status: 403 });
});

it('rechecks session expiry, removes expired provider endpoints and cascades account deletion', async () => {
  const { browser, userId } = await fixture.signup();
  const input = registration();
  const activity = new PushNotifications(fixture.db, config, send);

  await expect(call(browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  const [row] = await fixture.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint));

  send.mockResolvedValueOnce(404);

  await expect(activity.notify(userId, 'activity')).resolves.toEqual({ sent: 0, expired: 1, failed: 0 });

  await expect(call(browser, 'PUT', input)).resolves.toMatchObject({ status: 204 });

  await fixture.db
    .update(authSchema.sessions)
    .set({ expire: new Date(0) })
    .where(eq(authSchema.sessions.sid, row.sessionId));

  send.mockClear();

  await expect(activity.notify(userId, 'activity')).resolves.toEqual({ sent: 0, expired: 0, failed: 0 });

  expect(send).not.toHaveBeenCalled();

  await fixture.db.delete(authSchema.users).where(eq(authSchema.users.id, userId));

  await expect(
    fixture.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint)),
  ).resolves.toEqual([]);
});

it('reports feature unavailability before reading registration data', async () => {
  const off = new PushNotifications(fixture.db);

  await expect(off.status('synthetic-session', randomUUID())).rejects.toMatchObject({
    status: 503,
    code: 'push_unavailable',
  });
});
