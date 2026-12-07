import { deviceActionMessage, operationIdSchema, type DeviceAction } from '@visomi-stack/shared-db';
import { HttpError } from '@visomi-stack/web-backend-shared';

import { input, type ScopeAccess } from '../access/service';

import { verifyDeviceAction } from './device-proof';
import { requireCurrentOperation } from './operation-time';
import type { PrivatePolicy, VaultAccess } from './vault-access';

export async function authorizeSyncDevice(
  vault: VaultAccess,
  context: ScopeAccess,
  policy: PrivatePolicy,
  { authorization, operationId, body }: { authorization?: DeviceAction; operationId?: string; body: unknown },
) {
  if (context.scope.kind !== policy.authorization.scope) {
    throw new HttpError(403, 'scope_access_denied');
  }

  if (!authorization) {
    throw new HttpError(403, 'device_approval_required');
  }

  const { key, registry } = await vault.registry(context, policy);
  const target = vault.identity(context);
  const id = input(operationIdSchema, operationId ?? authorization.operationId);
  const expected = { ...authorization, key, target, operationId: id, epoch: registry.epoch };

  if (deviceActionMessage(expected) !== deviceActionMessage(authorization)) {
    throw new HttpError(409, 'device_state_conflict');
  }

  const device = await vault.currentDevice(context, key, authorization.deviceId);

  if (!device) {
    throw new HttpError(403, 'device_approval_required');
  }

  verifyDeviceAction(device.signing, authorization, body);
  requireCurrentOperation(id, policy);

  return {
    key,
    registry,
    target,
    writer: {
      id: authorization.deviceId,
      accepted: device.writeGeneration === key.generation ? device.acceptedWrites : 0,
    },
  };
}
