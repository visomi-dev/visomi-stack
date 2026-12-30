import {
  authSchema,
  notificationSchema,
  persistenceSchema,
  vaultSchema,
  type Database,
} from '@visomi-stack/backend-db';
import { pushEndpoint, sendPush, type PushSender, type WebPushConfig } from '@visomi-stack/backend-shared/web-push';
import { HttpError } from '@visomi-stack/web-backend-shared';
import { and, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';

import { activeMethod, lockIdentity, validPrincipal, type Principal, type Transaction } from '../auth/shared/identity';

import type { PushRegistration } from './contract';

const { pushSubscriptions: subscriptions } = notificationSchema;
const { sessions, users } = authSchema;
const { keyDevices } = vaultSchema;
const { memberships, scopes } = persistenceSchema;
const storedPrincipal = sql`${sessions.sess}->'passport'->'user'`;
const liveSession = and(
  isNull(sessions.revokedAt),
  sql`${sessions.expire} > statement_timestamp()`,
  sql`${storedPrincipal}->>'id' = ${subscriptions.userId}::text`,
  sql`${storedPrincipal}->>'level' = 'full'`,
  sql`${storedPrincipal}->'version' = to_jsonb(${users.authVersion})`,
  sql`${users.emailVerifiedAt} IS NOT NULL`,
);

type Outcome = { sent: number; expired: number; failed: number };

export class PushNotifications {
  constructor(
    private readonly database: Database,
    private readonly config?: WebPushConfig,
    private readonly send: PushSender = sendPush,
  ) {}

  async status(sessionId: string, userId: string) {
    const { publicKey } = this.requireConfigured();
    const [subscription] = await this.database
      .select({ endpoint: subscriptions.endpoint, locale: subscriptions.locale })
      .from(subscriptions)
      .where(and(eq(subscriptions.sessionId, sessionId), eq(subscriptions.userId, userId)));

    return { publicKey, subscription: subscription ?? null };
  }

  requireConfigured(): WebPushConfig {
    if (!this.config) {
      throw new HttpError(503, 'push_unavailable');
    }

    return this.config;
  }

  async register(sessionId: string, principal: Principal, input: PushRegistration): Promise<void> {
    this.requireConfigured();

    await this.database.transaction(async (tx) => {
      const user = await lockIdentity(tx, sessionId, principal);

      if (!user.emailVerifiedAt) {
        throw new HttpError(403, 'permission_denied');
      }

      const { keys, locale, vaultDeviceId } = input;
      const endpoint = pushEndpoint(input.endpoint)?.href;

      if (!endpoint) {
        throw new HttpError(400, 'request_invalid');
      }

      if (vaultDeviceId) {
        const live = await liveDevice(tx, vaultDeviceId, principal.id);

        if (!live) {
          throw new HttpError(403, 'permission_denied');
        }
      }

      await tx
        .delete(subscriptions)
        .where(and(eq(subscriptions.sessionId, sessionId), ne(subscriptions.endpoint, endpoint)));

      const device = vaultDeviceId ?? null;
      const values = { userId: principal.id, sessionId, endpoint, ...keys, locale, vaultDeviceId: device };

      await tx
        .insert(subscriptions)
        .values(values)
        .onConflictDoUpdate({
          target: subscriptions.endpoint,
          set: {
            ...values,
            id: sql`CASE WHEN ${subscriptions.sessionId} = excluded.session_id THEN ${subscriptions.id} ELSE gen_random_uuid() END`,
            createdAt: sql`CASE WHEN ${subscriptions.sessionId} = excluded.session_id THEN ${subscriptions.createdAt} ELSE now() END`,
            vaultDeviceId: sql`CASE WHEN ${subscriptions.sessionId} = excluded.session_id
            THEN coalesce(excluded.vault_device_id, ${subscriptions.vaultDeviceId}) ELSE excluded.vault_device_id END`,
          },
        });
    });
  }

  async remove(sessionId: string, userId: string): Promise<void> {
    this.requireConfigured();

    await this.database
      .delete(subscriptions)
      .where(and(eq(subscriptions.sessionId, sessionId), eq(subscriptions.userId, userId)));
  }

  async test(sessionId: string, userId: string, kind: string): Promise<void> {
    const config = this.requireConfigured();
    const result = await this.deliver(config, kind, userId, eq(subscriptions.sessionId, sessionId));

    if (result.expired) {
      throw new HttpError(410, 'push_expired');
    }

    if (result.failed) {
      throw new HttpError(503, 'push_unavailable');
    }

    if (!result.sent) {
      throw new HttpError(404, 'push_subscription_missing');
    }
  }

  notify(userId: string, kind: string): Promise<Outcome> {
    return this.config ? this.deliver(this.config, kind, userId) : Promise.resolve({ sent: 0, expired: 0, failed: 0 });
  }

  private async deliver(config: WebPushConfig, kind: string, userId: string, target?: SQL): Promise<Outcome> {
    const recipient = and(eq(subscriptions.userId, userId), target);
    const rows = await this.database
      .select({ id: subscriptions.id, sessionId: subscriptions.sessionId, deviceId: subscriptions.vaultDeviceId })
      .from(subscriptions)
      .innerJoin(sessions, eq(sessions.sid, subscriptions.sessionId))
      .innerJoin(users, eq(users.id, subscriptions.userId))
      .where(and(recipient, liveSession));
    const result: Outcome = { sent: 0, expired: 0, failed: 0 };

    for (const { id, sessionId, deviceId } of rows) {
      try {
        const outcome = await this.database.transaction(async (tx) => {
          const live = await lockRecipient(tx, sessionId, userId, deviceId);

          if (!live) {
            return;
          }

          // Recheck each recipient and hold its row through the bounded POST. A takeover cannot
          // commit while a send to the previous owner is starting or still in flight.
          const [row] = await tx
            .select({ endpoint: subscriptions.endpoint, p256dh: subscriptions.p256dh, auth: subscriptions.auth })
            .from(subscriptions)
            .innerJoin(sessions, eq(sessions.sid, subscriptions.sessionId))
            .innerJoin(users, eq(users.id, subscriptions.userId))
            .where(
              and(
                eq(subscriptions.id, id),
                deviceId ? eq(subscriptions.vaultDeviceId, deviceId) : isNull(subscriptions.vaultDeviceId),
                recipient,
                liveSession,
              ),
            )
            .for('update', { of: subscriptions });

          if (!row) {
            return;
          }

          const { endpoint, p256dh, auth } = row;

          if (!pushEndpoint(endpoint)) {
            return 'failed';
          }

          const status = await this.send(config, { endpoint, keys: { p256dh, auth } }, kind);

          if (status === 404 || status === 410) {
            await tx
              .delete(subscriptions)
              .where(
                and(
                  eq(subscriptions.id, id),
                  eq(subscriptions.endpoint, endpoint),
                  eq(subscriptions.p256dh, p256dh),
                  eq(subscriptions.auth, auth),
                ),
              );

            return 'expired';
          }

          return status >= 200 && status < 300 ? 'sent' : 'failed';
        });

        if (outcome) {
          result[outcome]++;
        }
      } catch {
        result.failed++;
      }
    }

    return result;
  }
}

async function liveDevice(tx: Transaction, deviceId: string, userId: string): Promise<boolean> {
  const [device] = await tx
    .select({ id: keyDevices.id })
    .from(keyDevices)
    .innerJoin(scopes, and(eq(scopes.tenantId, keyDevices.tenantId), eq(scopes.id, keyDevices.scopeId)))
    .innerJoin(
      memberships,
      and(eq(memberships.tenantId, keyDevices.tenantId), eq(memberships.userId, keyDevices.ownerId)),
    )
    .where(
      and(
        eq(keyDevices.id, deviceId),
        eq(keyDevices.ownerId, userId),
        eq(keyDevices.removalRequested, false),
        eq(scopes.deletingBackup, false),
        isNull(keyDevices.revokedAt),
        isNull(memberships.revokedAt),
      ),
    )
    .for('share', { of: [keyDevices, memberships, scopes] });

  return Boolean(device);
}

async function lockRecipient(
  tx: Transaction,
  sessionId: string,
  userId: string,
  deviceId: string | null,
): Promise<boolean> {
  // Match the identity lock order used by registration and account mutations.
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('share');
  const [session] = await tx
    .select({ principal: storedPrincipal })
    .from(sessions)
    .where(
      and(eq(sessions.sid, sessionId), isNull(sessions.revokedAt), sql`${sessions.expire} > statement_timestamp()`),
    )
    .for('share');
  const principal = session?.principal;

  if (
    !user?.emailVerifiedAt ||
    !validPrincipal(principal) ||
    principal.id !== userId ||
    principal.version !== user.authVersion ||
    principal.level !== 'full' ||
    (principal.method === 'password' && !user.passwordHash)
  ) {
    return false;
  }

  const active = await activeMethod(tx, principal);

  return active && (!deviceId || liveDevice(tx, deviceId, userId));
}
