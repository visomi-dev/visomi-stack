import { createHash } from 'node:crypto';

import { persistenceSchema } from '@visomi-stack/backend-db';
import { syntheticHybridPolicy, type PersistenceAction, type ProductPolicy } from '@visomi-stack/shared-db';
import { HttpError } from '@visomi-stack/web-backend-shared';
import { and, eq } from 'drizzle-orm';

import type { Principal, Transaction } from '../auth/shared/identity';

import type { AccessTarget } from './contracts';

const { scopes } = persistenceSchema;

export type SessionActor = { sessionId: string; principal: Principal };
export type ScopeAccess = {
  tx: Transaction;
  actor: SessionActor;
  target: AccessTarget;
  tenant: typeof persistenceSchema.tenants.$inferSelect;
  scope: typeof scopes.$inferSelect;
  ancestry: readonly (typeof scopes.$inferSelect)[];
  membership: typeof persistenceSchema.memberships.$inferSelect;
  actions: readonly PersistenceAction[];
};

export type ScheduledVaultMaintenanceAccess = Pick<ScopeAccess, 'tx' | 'target' | 'scope' | 'ancestry'>;

export function hashPolicy(policy: ProductPolicy) {
  return createHash('sha256').update(JSON.stringify(policy)).digest('hex');
}

export const scheduledVaultDomains = syntheticHybridPolicy.domains.filter(
  (policy) =>
    policy.readers === 'client-keys-only' &&
    policy.location === 'synchronized' &&
    policy.authorization.scope === 'resource',
);

export async function scopeAncestry(tx: Transaction, target: AccessTarget) {
  const ancestry: (typeof scopes.$inferSelect)[] = [];
  let scopeId: string | null = target.scopeId;

  for (let depth = 0; scopeId && depth < 3; depth++) {
    const [scope] = await tx
      .select()
      .from(scopes)
      .where(and(eq(scopes.tenantId, target.tenantId), eq(scopes.id, scopeId)));

    if (!scope && !ancestry.length) {
      return ancestry;
    }

    if (!scope || ancestry.some((entry) => entry.id === scope.id)) {
      throw new HttpError(403, 'scope_access_denied');
    }

    ancestry.push(scope);
    scopeId = scope.parentId;
  }

  return ancestry;
}

export function authorizedScope(ancestry: Awaited<ReturnType<typeof scopeAncestry>>, target: AccessTarget) {
  const scope = ancestry[0];
  const kinds = ancestry.map((entry) => entry.kind).join('/');

  if (
    !scope ||
    ancestry.at(-1)?.id !== target.tenantId ||
    !['tenant', 'group/tenant', 'resource/tenant', 'resource/group/tenant'].includes(kinds)
  ) {
    throw new HttpError(403, 'scope_access_denied');
  }

  return scope;
}
