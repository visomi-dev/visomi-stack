import { ok } from 'node:assert/strict';

import { notificationSchema, persistenceSchema, vaultSchema } from '@visomi-stack/backend-db';
import type { PushSender, WebPushConfig } from '@visomi-stack/backend-shared/web-push';
import { and, eq, ne, sql, SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { current, session, storage, user } from '../../tests/support/auth-state';

import type { PushRegistration } from './contract';
import { PushNotifications } from './service';

const config: WebPushConfig = {
  publicKey: 'synthetic-public',
  privateKey: 'synthetic-private',
  subject: 'mailto:push@example.test',
};
const registration: PushRegistration = {
  endpoint: 'https://fcm.googleapis.com/send/synthetic-recipient',
  keys: { p256dh: 'synthetic-public-key', auth: 'synthetic-auth-secret' },
  locale: 'es',
};
const { pushSubscriptions } = notificationSchema;
const { keyDevices } = vaultSchema;
const { memberships, scopes } = persistenceSchema;
const deviceId = '55555555-5555-4555-8555-555555555555';
const candidate = { id: '66666666-6666-4666-8666-666666666666', sessionId: session.sid, deviceId: null };
const stored = { endpoint: registration.endpoint, ...registration.keys };
const empty = { sent: 0, expired: 0, failed: 0 };

function fixture(results: unknown[] = []) {
  const database = storage(results);
  const send = vi.fn<PushSender>().mockResolvedValue(201);

  return { ...database, send, push: new PushNotifications(database.db, config, send) };
}

function deliveryResults() {
  return [[candidate], [user], [{ principal: current }], [stored]];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('push subscription management', () => {
  it('reports unavailable settings and skips background sends when unconfigured', async () => {
    const { db, run } = storage();
    const send = vi.fn<PushSender>();
    const push = new PushNotifications(db, undefined, send);

    await expect(push.status(session.sid, user.id)).rejects.toMatchObject({ status: 503, code: 'push_unavailable' });

    await expect(push.notify(user.id, 'activity')).resolves.toEqual(empty);

    expect(run).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it.each([null, { endpoint: registration.endpoint, locale: registration.locale }])(
    'returns the public key and this session’s subscription (%j)',
    async (subscription) => {
      const { db, step, push } = fixture([subscription ? [subscription] : []]);
      const select = vi.spyOn(db, 'select');

      await expect(push.status(session.sid, user.id)).resolves.toEqual({ publicKey: config.publicKey, subscription });

      expect(select).toHaveBeenCalledExactlyOnceWith({
        endpoint: pushSubscriptions.endpoint,
        locale: pushSubscriptions.locale,
      });
      expect(step).toHaveBeenCalledWith(
        'where',
        and(eq(pushSubscriptions.sessionId, session.sid), eq(pushSubscriptions.userId, user.id)),
      );
    },
  );

  it.each([undefined, deviceId])(
    'takes over an endpoint while retaining identity only within the same session (%s)',
    async (vaultDeviceId) => {
      const { db, step, push } = fixture([[user], [session], ...(vaultDeviceId ? [[{ id: vaultDeviceId }]] : [])]);
      const transaction = vi.spyOn(db, 'transaction');
      const endpoint = registration.endpoint;
      const values = {
        userId: user.id,
        sessionId: session.sid,
        endpoint,
        ...registration.keys,
        locale: registration.locale,
        vaultDeviceId: vaultDeviceId ?? null,
      };

      await expect(
        push.register(session.sid, current, {
          ...registration,
          endpoint: endpoint.replace('fcm', 'FCM'),
          vaultDeviceId,
        }),
      ).resolves.toBeUndefined();

      expect(transaction).toHaveBeenCalledOnce();

      if (vaultDeviceId) {
        expect(step).toHaveBeenCalledWith('for', 'share', { of: [keyDevices, memberships, scopes] });
      }

      expect(step).toHaveBeenCalledWith(
        'where',
        and(eq(pushSubscriptions.sessionId, session.sid), ne(pushSubscriptions.endpoint, endpoint)),
      );
      expect(step).toHaveBeenCalledWith('values', values);
      expect(step).toHaveBeenLastCalledWith('onConflictDoUpdate', {
        target: pushSubscriptions.endpoint,
        set: {
          ...values,
          id: sql`CASE WHEN ${pushSubscriptions.sessionId} = excluded.session_id THEN ${pushSubscriptions.id} ELSE gen_random_uuid() END`,
          createdAt: sql`CASE WHEN ${pushSubscriptions.sessionId} = excluded.session_id THEN ${pushSubscriptions.createdAt} ELSE now() END`,
          vaultDeviceId: sql`CASE WHEN ${pushSubscriptions.sessionId} = excluded.session_id
            THEN coalesce(excluded.vault_device_id, ${pushSubscriptions.vaultDeviceId}) ELSE excluded.vault_device_id END`,
        },
      });
    },
  );

  it.each([
    { scenario: 'the session has expired', results: [[user], []], change: {}, status: 401, code: 'session_expired' },
    {
      scenario: 'the email is unverified',
      results: [[{ ...user, emailVerifiedAt: null }], [session]],
      change: {},
      status: 403,
      code: 'permission_denied',
    },
    {
      scenario: 'the endpoint is disallowed',
      results: [[user], [session]],
      change: { endpoint: 'https://other.example.test/send/synthetic' },
      status: 400,
      code: 'request_invalid',
    },
    {
      scenario: 'the device is no longer live or owned',
      results: [[user], [session], []],
      change: { vaultDeviceId: deviceId },
      status: 403,
      code: 'permission_denied',
    },
  ])('keeps the current registration when $scenario', async ({ results, change, status, code }) => {
    const { db, push } = fixture(results);
    const remove = vi.spyOn(db, 'delete');
    const insert = vi.spyOn(db, 'insert');

    await expect(push.register(session.sid, current, { ...registration, ...change })).rejects.toMatchObject({
      status,
      code,
    });

    expect(remove).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });

  it('removes only the current session’s subscription for the authenticated owner', async () => {
    const { db, step, push } = fixture();
    const remove = vi.spyOn(db, 'delete');

    await expect(push.remove(session.sid, user.id)).resolves.toBeUndefined();

    expect(remove).toHaveBeenCalledExactlyOnceWith(pushSubscriptions);
    expect(step).toHaveBeenCalledExactlyOnceWith(
      'where',
      and(eq(pushSubscriptions.sessionId, session.sid), eq(pushSubscriptions.userId, user.id)),
    );
  });
});

describe('push delivery', () => {
  it('keeps the rechecked subscription locked until the send resolves', async () => {
    const { db, push, send, step } = fixture(deliveryResults());
    const transaction = vi.spyOn(db, 'transaction');
    const pending = deferred<number>();
    const started = deferred<void>();

    send.mockImplementationOnce(() => {
      started.resolve();

      return pending.promise;
    });

    const result = push.test(session.sid, user.id, 'test');

    await Promise.race([started.promise, result]);

    expect(step).toHaveBeenLastCalledWith('for', 'update', { of: pushSubscriptions });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      config,
      { endpoint: registration.endpoint, keys: registration.keys },
      'test',
    );
    expect(step.mock.invocationCallOrder.at(-1)!).toBeLessThan(send.mock.invocationCallOrder[0]);
    const committed = vi.fn();
    const completion = transaction.mock.results[0].value.then(committed);

    await Promise.resolve();

    expect(committed).not.toHaveBeenCalled();
    pending.resolve(201);

    await expect(result).resolves.toBeUndefined();

    await completion;

    expect(committed).toHaveBeenCalledExactlyOnceWith('sent');
  });

  it.each([
    { scenario: 'owner was deleted', owner: [], identity: [{ principal: current }] },
    {
      scenario: 'email verification changed',
      owner: [{ ...user, emailVerifiedAt: null }],
      identity: [{ principal: current }],
    },
    { scenario: 'session was revoked or expired', owner: [user], identity: [] },
    {
      scenario: 'session belongs to a different user',
      owner: [user],
      identity: [{ principal: { ...current, id: deviceId } }],
    },
    {
      scenario: 'authentication version changed',
      owner: [{ ...user, authVersion: current.version + 1 }],
      identity: [{ principal: current }],
    },
    {
      scenario: 'session no longer grants full access',
      owner: [user],
      identity: [{ principal: { ...current, level: 'unverified' } }],
    },
    { scenario: 'password was removed', owner: [{ ...user, passwordHash: null }], identity: [{ principal: current }] },
    {
      scenario: 'passkey was revoked',
      owner: [user],
      identity: [{ principal: { ...current, method: 'passkey', methodId: deviceId } }],
      method: [[]],
    },
  ])('skips a previously listed recipient after the $scenario', async ({ owner, identity, method = [] }) => {
    const { push, run, send } = fixture([[candidate], owner, identity, ...method, [stored]]);

    await expect(push.notify(user.id, 'activity')).resolves.toEqual(empty);

    expect(run).toHaveBeenCalledTimes(3 + method.length);
    expect(send).not.toHaveBeenCalled();
  });

  it('skips a linked subscription when its device is no longer live', async () => {
    const { push, step, send } = fixture([
      [{ ...candidate, deviceId }],
      [user],
      [{ principal: current }],
      [],
      [stored],
    ]);

    await expect(push.notify(user.id, 'activity')).resolves.toEqual(empty);

    expect(step).toHaveBeenLastCalledWith('for', 'share', { of: [keyDevices, memberships, scopes] });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not send to a device subscription taken over before the locked recheck', async () => {
    const { push, step, send } = fixture([
      [{ ...candidate, deviceId }],
      [user],
      [{ principal: current }],
      [{ id: deviceId }],
      [],
    ]);

    await expect(push.notify(user.id, 'activity')).resolves.toEqual(empty);

    expect(step).toHaveBeenLastCalledWith('for', 'update', { of: pushSubscriptions });
    expect(send).not.toHaveBeenCalled();

    const [, predicate] = step.mock.calls.filter(([name]) => name === 'where').at(-1)!;

    ok(predicate instanceof SQL);
    const rechecked = new PgDialect().sqlToQuery(predicate);

    expect(rechecked.params).toEqual([candidate.id, deviceId, user.id]);
    expect(rechecked.sql).toContain('"notification_push_subscriptions"."id" = $1');
    expect(rechecked.sql).toContain('"notification_push_subscriptions"."vault_device_id" = $2');
    expect(rechecked.sql).toContain('"notification_push_subscriptions"."user_id" = $3');
    expect(rechecked.sql).toContain('statement_timestamp()');
    expect(rechecked.sql).toContain('to_jsonb(');
  });

  it('returns a missing subscription error when the test session has no live recipient', async () => {
    const { push, send } = fixture([[]]);

    await expect(push.test(session.sid, user.id, 'test')).rejects.toMatchObject({
      status: 404,
      code: 'push_subscription_missing',
    });

    expect(send).not.toHaveBeenCalled();
  });

  it.each([404, 410])('cleans up the exact expired subscription on HTTP %i', async (status) => {
    const { db, push, step, send } = fixture(deliveryResults());
    const remove = vi.spyOn(db, 'delete');

    send.mockResolvedValueOnce(status);

    await expect(push.test(session.sid, user.id, 'test')).rejects.toMatchObject({ status: 410, code: 'push_expired' });

    expect(remove).toHaveBeenCalledExactlyOnceWith(pushSubscriptions);
    expect(step).toHaveBeenLastCalledWith(
      'where',
      and(
        eq(pushSubscriptions.id, candidate.id),
        eq(pushSubscriptions.endpoint, stored.endpoint),
        eq(pushSubscriptions.p256dh, stored.p256dh),
        eq(pushSubscriptions.auth, stored.auth),
      ),
    );
    expect(send.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  });

  it.each([0, 307, 429, 500])('preserves the subscription on provider failure HTTP %i', async (status) => {
    const { db, push, send } = fixture(deliveryResults());
    const remove = vi.spyOn(db, 'delete');

    send.mockResolvedValueOnce(status);

    await expect(push.test(session.sid, user.id, 'test')).rejects.toMatchObject({
      status: 503,
      code: 'push_unavailable',
    });

    expect(remove).not.toHaveBeenCalled();
  });

  it('reports a disallowed stored endpoint as failed without contacting the provider', async () => {
    const { push, send } = fixture([
      [candidate],
      [user],
      [{ principal: current }],
      [{ ...stored, endpoint: 'https://other.example.test/synthetic' }],
    ]);

    await expect(push.notify(user.id, 'activity')).resolves.toEqual({ ...empty, failed: 1 });

    expect(send).not.toHaveBeenCalled();
  });

  it('maps a transport error containing the endpoint to a controlled failure', async () => {
    const { db, push, send } = fixture(deliveryResults());
    const remove = vi.spyOn(db, 'delete');

    send.mockRejectedValueOnce(new Error(`synthetic provider response for ${registration.endpoint}`));

    await expect(push.test(session.sid, user.id, 'test')).rejects.toMatchObject({
      status: 503,
      code: 'push_unavailable',
      message: 'push_unavailable',
      publicMessage: undefined,
      body: undefined,
    });

    expect(remove).not.toHaveBeenCalled();
  });

  it('continues to the next session if expired cleanup fails', async () => {
    const next = { ...candidate, id: deviceId, sessionId: 'synthetic-other-session' };
    const [, ...recheck] = deliveryResults();
    const { push, send } = fixture([[candidate, next], ...recheck, new Error('synthetic cleanup error'), ...recheck]);

    send.mockResolvedValueOnce(410);

    await expect(push.notify(user.id, 'activity')).resolves.toEqual({ sent: 1, expired: 0, failed: 1 });

    expect(send).toHaveBeenCalledTimes(2);
  });
});
