import { HttpError } from '@visomi-stack/web-backend-shared';
import type { z } from 'zod';

import type { Access, SessionActor } from '../access/service';
import type { AuthConfig } from '../auth/shared/config';

import type { recoveryReplacementSchema } from './device-schemas';
import {
  appendMembership,
  committedMembership,
  membershipRows,
  requireMembershipSignerAuthentication,
} from './membership';
import { recoveryCopyIds } from './recovery-copies';
import { VaultAccess } from './vault-access';

export async function replaceRecovery(
  access: Access,
  actor: SessionActor,
  { tenantId, scopeId, domain }: { tenantId: string; scopeId: string; domain: string },
  { revoke, rotate }: z.infer<typeof recoveryReplacementSchema>,
  auth: AuthConfig,
) {
  const vault = new VaultAccess(access);

  const { change } = revoke.payload;

  if (change.kind !== 'revoke' || rotate.payload.change.kind !== 'rotate' || change.deviceIds.length !== 1) {
    throw new HttpError(400, 'device_proof_invalid');
  }

  return access.withScope(actor, { tenantId, scopeId }, 'share', async (context) => {
    const { key, registry } = await vault.registry(context, vault.policy(domain), true);
    const rows = await membershipRows(context, domain);
    // The registry requires a committed bootstrap, and withScope holds the tenant lock.
    const head = committedMembership(rows)!;

    const [retiringId] = change.deviceIds;
    const retiring = head.members.get(retiringId);
    const ownerId = actor.principal.id;

    if (retiring?.memberKind !== 'recovery' || retiring.challenge.ownerId !== ownerId) {
      throw new HttpError(403, 'scope_access_denied');
    }

    const active = await vault.currentDevice(context, key, retiringId);

    if (!active) {
      throw new HttpError(403, 'scope_access_denied');
    }

    const copies = await recoveryCopyIds(context, domain);
    const hasOtherBackup = [...head.members].some(
      ([id, member]) => id !== retiringId && member.memberKind === 'recovery' && copies.has(id),
    );

    if (!hasOtherBackup) {
      throw new HttpError(409, 'device_state_conflict');
    }

    requireMembershipSignerAuthentication(context, head, rotate.payload.signer, auth);

    const revoked = await appendMembership(access, auth, context, key, { record: revoke, registry });
    const final = await appendMembership(access, auth, context, key, { record: rotate, registry: revoked });

    return { generation: final.generation, epoch: final.epoch, phase: final.phase };
  });
}
