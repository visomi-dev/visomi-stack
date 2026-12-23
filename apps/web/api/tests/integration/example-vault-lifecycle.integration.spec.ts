import { persistenceSchema, vaultSchema } from '@visomi-stack/backend-db';
import {
  exampleVaultWorkspacePageSchema,
  exampleWorkspaceTargetSchema,
  syncHeadSchema,
  verifyMembershipRecord,
} from '@visomi-stack/shared-db';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

import { Access } from '../../src/access/service';
import { membershipCrypto } from '../../src/db/device-proof';
import { KeyDevices } from '../../src/db/devices';

import {
  authRuntime,
  backupObjects,
  base,
  browserSession,
  client,
  fixture,
  grant,
  policy,
  resource,
  enableBackupObjects,
  pairingNotice,
  vaultNotice,
} from './support/persistence';
import {
  boot,
  bootstrapBody,
  deliver,
  domain,
  identity,
  membershipHead,
  prove,
  request,
  push,
  transition,
  vaultBase,
} from './support/vault';

let corruptReadback = false;

enableBackupObjects((objects) => ({
  ...objects,
  async get(key, bytes) {
    const body = await objects.get(key, bytes);

    return corruptReadback ? body.slice(1) : body;
  },
}));
it('commits both enrolled identities together and rejects mismatched recovery approval', async () => {
  const f = await fixture();
  const created = await f.owner.call('/example/vault/workspaces/setup', 'POST', {});
  const target = exampleWorkspaceTargetSchema.parse(created.body);
  const primaryDevice = identity();
  const recoveryDevice = identity();
  const make = async (scope: typeof target) => {
    const first = await request(f.owner, scope, primaryDevice);
    const proof = await request(f.owner, scope, recoveryDevice);
    const { primary } = await bootstrapBody(primaryDevice, first);
    const head = await verifyMembershipRecord(membershipCrypto, primary);
    const change = { kind: 'approve' as const, memberKind: 'recovery' as const, proof, delivery: deliver(proof) };

    const record = await transition(primaryDevice, head, change);

    return { primary, recovery: record, change };
  };
  const submit = (scope: typeof target, body: unknown) =>
    f.owner.call(`${vaultBase(scope)}/devices/bootstrap`, 'POST', body);
  const input = await make(target);

  for (const payload of [
    {
      ...input.recovery.payload,
      change: { ...input.change, proof: { ...input.change.proof, ownerId: f.outsider.actor.principal.id } },
    },
    { ...input.recovery.payload, signer: recoveryDevice.id },
  ]) {
    await expect(
      submit(target, { primary: input.primary, recovery: { ...input.recovery, payload } }),
    ).resolves.toMatchObject({ status: 400 });
  }
  const invalid = { ...input.recovery, payload: { ...input.recovery.payload, epoch: 3 } };

  await expect(submit(target, { primary: input.primary, recovery: invalid })).resolves.toMatchObject({ status: 409 });

  await expect(f.owner.call(`${vaultBase(target)}/devices`)).resolves.toMatchObject({
    status: 409,
    body: { error: 'key_scope_uninitialized' },
  });

  const inline = await make(f.target);

  await expect(submit(f.target, { primary: inline.primary, recovery: inline.recovery })).resolves.toMatchObject({
    status: 403,
  });

  const valid = await make(target);

  await expect(submit(target, { primary: valid.primary, recovery: valid.recovery })).resolves.toMatchObject({
    status: 200,
    body: { epoch: 2 },
  });

  await expect(f.owner.call(`${vaultBase(target)}/devices/${recoveryDevice.id}/delivery`)).resolves.toMatchObject({
    status: 200,
    body: { next: valid.recovery.next },
  });
});

it('denies recovery without the manifest grant and lets an old Vault owner set up a new vault', async () => {
  const owner = await client();
  const legacy = structuredClone(policy);
  const privateDomain = legacy.domains[1];

  if (privateDomain.readers !== 'client-keys-only') {
    throw new Error('synthetic_fixture_invalid');
  }

  delete privateDomain.objectBackedRecovery;
  const access = new Access(resource.db, legacy);
  const setup = await access.startExampleVault(owner.actor);
  const target = exampleWorkspaceTargetSchema.parse(setup);
  const devices = new KeyDevices(access, authRuntime.config);
  const primaryDevice = identity();
  const recoveryDevice = identity(primaryDevice.encryption);
  const challenge = async (device: typeof primaryDevice) => {
    const requested = await devices.request(owner.actor, target, domain, { deviceId: device.id, keys: device.keys });

    return prove(device, requested);
  };
  const primaryProof = await challenge(primaryDevice);
  const { primary } = await bootstrapBody(primaryDevice, primaryProof);
  const proof = await challenge(recoveryDevice);
  const head = await verifyMembershipRecord(membershipCrypto, primary);
  const recovery = await transition(primaryDevice, head, {
    kind: 'approve',
    memberKind: 'recovery',
    proof,
    delivery: deliver(proof),
  });

  await expect(devices.bootstrap(owner.actor, target, domain, { primary, recovery })).rejects.toMatchObject({
    status: 403,
    code: 'scope_access_denied',
  });

  const retryProof = await challenge(primaryDevice);
  const retry = await bootstrapBody(primaryDevice, retryProof);

  await devices.bootstrap(owner.actor, target, domain, { primary: retry.primary });

  await expect(owner.call(`${vaultBase(target)}/devices`)).resolves.toMatchObject({
    status: 409,
    body: { error: 'policy_migration_required' },
  });

  await expect(owner.call('/example/vault/workspaces')).resolves.toMatchObject({
    status: 200,
    body: { items: [], pendingSetup: false },
  });

  const replacement = await owner.call('/example/vault/workspaces/setup', 'POST', {});

  expect(replacement.status).toBe(200);
  expect(exampleWorkspaceTargetSchema.parse(replacement.body).tenantId).not.toBe(target.tenantId);
});

it('invalidates backed Vault watchers after approval, revocation, and rotation', async () => {
  const f = await fixture();
  const setup = await f.owner.call('/example/vault/workspaces/setup', 'POST', {});
  const target = exampleWorkspaceTargetSchema.parse(setup.body);
  const primary = identity();
  const first = await boot({ ...f, target }, primary);
  const peer = await request(f.owner, target, identity(primary.encryption));
  const path = `${vaultBase(target)}/devices`;
  const initial = await membershipHead(f.owner, target);
  const approved = await transition(primary, initial, {
    kind: 'approve',
    memberKind: 'device',
    proof: peer,
    delivery: deliver(peer),
  });

  vaultNotice.mockRejectedValueOnce(new Error('Synthetic unavailable notification transport'));

  await expect(f.owner.call(`${path}/approve`, 'POST', approved)).resolves.toMatchObject({ status: 200 });

  expect(vaultNotice).toHaveBeenCalledExactlyOnceWith(target.scopeId, 'private-resources', 0);
  expect(pairingNotice).toHaveBeenCalledExactlyOnceWith(peer.ownerId);
  const afterApproval = await membershipHead(f.owner, target);
  const revoked = await transition(primary, afterApproval, {
    kind: 'revoke',
    deviceIds: [peer.deviceId],
  });

  await expect(f.owner.call(`${path}/revoke`, 'POST', revoked)).resolves.toMatchObject({ status: 200 });

  expect(vaultNotice).toHaveBeenCalledTimes(2);
  expect(vaultNotice).toHaveBeenLastCalledWith(target.scopeId, 'private-resources', 0);
  expect(pairingNotice).toHaveBeenCalledOnce();
  const afterRevocation = await membershipHead(f.owner, target);
  const rotated = await transition(primary, afterRevocation, {
    kind: 'rotate',
    deliveries: [deliver(first, 2)],
  });

  await expect(f.owner.call(`${path}/rotate`, 'POST', rotated)).resolves.toMatchObject({ status: 200 });

  expect(vaultNotice).toHaveBeenCalledTimes(3);
  expect(vaultNotice).toHaveBeenLastCalledWith(target.scopeId, 'private-resources', 0);
  expect(pairingNotice).toHaveBeenCalledTimes(2);
  expect(pairingNotice).toHaveBeenLastCalledWith(first.ownerId);
});

it('requires owner confirmation and fresh strong authentication to start deletion, then resumes after expiry', async () => {
  const f = await fixture();
  const create = async () => {
    const response = await f.owner.call('/example/vault/workspaces/setup', 'POST', { additional: true });

    return exampleWorkspaceTargetSchema.parse(response.body);
  };
  const target = await create();
  const device = identity();
  const primary = await boot({ ...f, target }, device);
  const other = await create();

  await boot({ ...f, target: other }, identity());

  const endpoint = `/example/vault/workspaces/${target.tenantId}/${target.scopeId}`;
  const remove = (scopeId = target.scopeId, headers?: Record<string, string>) =>
    f.owner.call(endpoint, 'DELETE', { confirmScopeId: scopeId }, headers);

  await expect(remove(other.scopeId)).resolves.toMatchObject({ status: 403 });

  await expect(f.outsider.call(endpoint, 'DELETE', { confirmScopeId: target.scopeId })).resolves.toMatchObject({
    status: 403,
  });

  await expect(
    f.owner.call(`${base({ tenantId: target.tenantId, scopeId: target.tenantId })}/members`, 'PUT', {
      userId: f.member.actor.principal.id,
      active: true,
    }),
  ).resolves.toMatchObject({ status: 200 });

  await grant(f, 'manager', target);

  await expect(f.member.call(endpoint, 'DELETE', { confirmScopeId: target.scopeId })).resolves.toMatchObject({
    status: 403,
  });

  await expect(
    f.owner.call(`/example/vault/workspaces/${f.tenant.tenantId}/${f.tenant.scopeId}`, 'DELETE', {
      confirmScopeId: f.tenant.scopeId,
    }),
  ).resolves.toMatchObject({ status: 403 });

  await expect(
    f.owner.call(`/example/vault/workspaces/${f.target.tenantId}/${f.target.scopeId}`, 'DELETE', {
      confirmScopeId: f.target.scopeId,
    }),
  ).resolves.toMatchObject({ status: 403 });

  expect(vaultNotice).not.toHaveBeenCalled();
  const write = push(device, primary);
  const stored = await f.owner.call(`${vaultBase(target)}/sync/push`, 'POST', write);

  expect(stored.status).toBe(200);

  const authenticatedAt = Date.now();
  const strong = await browserSession({ ...f.owner.actor.principal, secondFactor: 'email', authenticatedAt });
  const stale = await browserSession({
    ...f.owner.actor.principal,
    secondFactor: 'email',
    authenticatedAt: authenticatedAt - authRuntime.config.freshMaxAge - 1000,
  });
  const headers = { cookie: `visomi.sid=${strong.cookie}`, 'x-csrf-token': strong.csrf };
  const staleHeaders = { cookie: `visomi.sid=${stale.cookie}`, 'x-csrf-token': stale.csrf };
  const reauth = { status: 401, body: { error: 'reauthentication_required' } };
  const directory = '/example/vault/workspaces';
  const list = () => f.owner.call(`${directory}?includeDeleting=true`);
  const roster = () => f.owner.call(`${vaultBase(target)}/devices`);
  const scope = () =>
    resource.db.select().from(persistenceSchema.scopes).where(eq(persistenceSchema.scopes.id, target.scopeId));
  const events = () =>
    resource.db.select().from(vaultSchema.opaqueEvents).where(eq(vaultSchema.opaqueEvents.scopeId, target.scopeId));
  const before = await Promise.all([list(), roster(), scope(), events()]);
  const objects = backupObjects!;
  const deleteObject = objects.delete.bind(objects);
  const deletes = vi.spyOn(objects, 'delete');

  vaultNotice.mockClear();

  try {
    await expect(remove(target.scopeId, staleHeaders)).resolves.toMatchObject(reauth);

    await expect(remove()).resolves.toMatchObject(reauth);

    await expect(Promise.all([list(), roster(), scope(), events()])).resolves.toEqual(before);

    expect(deletes).not.toHaveBeenCalled();
    expect(vaultNotice).not.toHaveBeenCalled();

    corruptReadback = true;

    await expect(
      f.owner.call(
        `${vaultBase(target)}/sync/push`,
        'POST',
        push(device, primary, {
          head: syncHeadSchema.parse(stored.body),
          epoch: 1,
          revision: 2,
          id: write.envelope.context.objectId,
        }),
      ),
    ).resolves.toMatchObject({ status: 503 });

    await expect(remove(target.scopeId, headers)).resolves.toMatchObject({ status: 409 });

    await resource.db
      .update(vaultSchema.backupStaging)
      .set({ expiresAt: new Date(0) })
      .where(eq(vaultSchema.backupStaging.scopeId, target.scopeId));

    deletes.mockImplementationOnce(deleteObject).mockRejectedValueOnce(new Error('Synthetic storage interruption'));
    vaultNotice.mockClear().mockRejectedValueOnce(new Error('Synthetic unavailable notification transport'));

    await expect(remove(target.scopeId, headers)).resolves.toMatchObject({ status: 503 });

    expect(deletes).toHaveBeenCalledTimes(2);
    expect(vaultNotice).toHaveBeenCalledExactlyOnceWith(target.scopeId, 'private-resources', 0);

    await expect(f.owner.call(`${vaultBase(target)}/devices`)).resolves.toMatchObject({ status: 409 });

    const cachedClient = exampleVaultWorkspacePageSchema.shape.items.element.omit({ deletingBackup: true }).array();
    const legacy = await f.owner.call(directory);

    expect(cachedClient.parse(legacy.body.items).map((item) => item.scopeId)).toEqual([other.scopeId]);
    const current = await list();

    expect(current.body.items).toHaveLength(2);
    expect(current.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scopeId: target.scopeId, deletingBackup: true }),
        expect.objectContaining({ scopeId: other.scopeId, deletingBackup: false }),
      ]),
    );

    await expect(remove(target.scopeId, staleHeaders)).resolves.toMatchObject({ status: 200 });

    expect(deletes).toHaveBeenCalledTimes(4);

    await expect(scope()).resolves.toEqual([]);

    await expect(events()).resolves.toEqual([]);
  } finally {
    corruptReadback = false;
    deletes.mockRestore();
  }

  expect(vaultNotice).toHaveBeenCalledTimes(2);
  expect(vaultNotice).toHaveBeenLastCalledWith(target.scopeId, 'private-resources', 0);

  await expect(f.owner.call(`${vaultBase(target)}/devices`)).resolves.toMatchObject({ status: 403 });

  await expect(f.owner.call(`${vaultBase(other)}/devices`)).resolves.toMatchObject({ status: 200 });

  await expect(
    f.owner.call(
      `/example/vault/workspaces/${other.tenantId}/${other.scopeId}`,
      'DELETE',
      { confirmScopeId: other.scopeId },
      headers,
    ),
  ).resolves.toMatchObject({ status: 200 });
});

it('protects the signed owner identities while allowing owner and manager revocation of non-owners', async () => {
  const f = await fixture();
  const setup = await f.owner.call('/example/vault/workspaces/setup', 'POST', {});
  const target = exampleWorkspaceTargetSchema.parse(setup.body);
  const path = `${vaultBase(target)}/devices`;
  const owner = identity();
  const recovery = identity(owner.encryption);
  const manager = identity(owner.encryption);
  const member = identity(owner.encryption);
  const ownerProof = await request(f.owner, target, owner);
  const recoveryProof = await request(f.owner, target, recovery);
  const { primary } = await bootstrapBody(owner, ownerProof);
  const initial = await verifyMembershipRecord(membershipCrypto, primary);
  const backup = await transition(owner, initial, {
    kind: 'approve',
    memberKind: 'recovery',
    proof: recoveryProof,
    delivery: deliver(recoveryProof),
  });

  await expect(f.owner.call(`${path}/bootstrap`, 'POST', { primary, recovery: backup })).resolves.toMatchObject({
    status: 200,
  });

  for (const [account, device, role] of [
    [f.member, manager, 'manager'],
    [f.outsider, member, 'editor'],
  ] as const) {
    const userId = account.actor.principal.id;

    await expect(
      f.owner.call(`${base({ tenantId: target.tenantId, scopeId: target.tenantId })}/members`, 'PUT', {
        userId,
        active: true,
      }),
    ).resolves.toMatchObject({ status: 200 });

    await expect(f.owner.call(`${base(target)}/grants`, 'PUT', { userId, role })).resolves.toMatchObject({
      status: 200,
    });

    const head = await membershipHead(f.owner, target);
    const proof = await request(account, target, device);
    const approve = await transition(owner, head, {
      kind: 'approve',
      memberKind: 'device',
      proof,
      delivery: deliver(proof),
    });

    await expect(f.owner.call(`${path}/approve`, 'POST', approve)).resolves.toMatchObject({ status: 200 });
  }

  const head = await membershipHead(f.owner, target);
  const before = await f.owner.call(path);

  for (const deviceIds of [[owner.id], [recovery.id, member.id]]) {
    const revoke = await transition(manager, head, { kind: 'revoke', deviceIds });

    await expect(f.member.call(`${path}/revoke`, 'POST', revoke)).resolves.toMatchObject({
      status: 403,
      body: { error: 'scope_access_denied' },
    });

    await expect(f.owner.call(path)).resolves.toEqual(before);
  }

  const removeMember = await transition(manager, head, { kind: 'revoke', deviceIds: [member.id] });

  await expect(f.member.call(`${path}/revoke`, 'POST', removeMember)).resolves.toMatchObject({
    status: 200,
    body: { epoch: head.pin.epoch + 1, phase: 'rotating' },
  });

  const after = await membershipHead(f.owner, target);
  const removeManager = await transition(owner, after, { kind: 'revoke', deviceIds: [manager.id] });

  await expect(f.owner.call(`${path}/revoke`, 'POST', removeManager)).resolves.toMatchObject({
    status: 200,
    body: { epoch: head.pin.epoch + 2 },
  });

  const final = await membershipHead(f.owner, target);

  expect([...final.members.keys()]).toEqual([owner.id, recovery.id]);
});
