import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

import { sessions, users } from './schema-auth';
import { pushSubscriptions } from './schema-notifications';

describe('push subscription schema contract', () => {
  it('cascades subscriptions with their required user and session', () => {
    const { foreignKeys } = getTableConfig(pushSubscriptions);

    expect(foreignKeys).toHaveLength(2);
    for (const [column, owner, key] of [
      [pushSubscriptions.userId, users, users.id],
      [pushSubscriptions.sessionId, sessions, sessions.sid],
    ] as const) {
      const foreignKey = foreignKeys.find((entry) => entry.reference().columns[0] === column);

      expect(column.notNull).toBe(true);
      expect(foreignKey?.reference()).toEqual({ columns: [column], foreignTable: owner, foreignColumns: [key] });
      expect(foreignKey?.onDelete).toBe('cascade');
    }
  });

  it('enforces one subscription per endpoint and session and constrains stored inputs', () => {
    const { checks, indexes } = getTableConfig(pushSubscriptions);

    expect(pushSubscriptions.endpoint.isUnique).toBe(true);
    expect(pushSubscriptions.sessionId.isUnique).toBe(true);
    expect(indexes.map(({ config }) => config.name)).toContain('notification_push_subscriptions_user_idx');
    expect(checks.map(({ name }) => name)).toEqual([
      'notification_push_endpoint_format',
      'notification_push_p256dh_format',
      'notification_push_auth_format',
      'notification_push_locale',
    ]);
  });
});
