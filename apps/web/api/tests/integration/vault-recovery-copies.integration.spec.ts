import { membershipLogSchema, verifyMembershipRecord } from '@visomi-stack/shared-db';
import { z } from 'zod';
import { authSchema, persistenceSchema, vaultSchema } from '@visomi-stack/backend-db';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';

import { Access } from '../../src/access/service';
import { membershipCrypto } from '../../src/db/device-proof';
import { VaultAccess } from '../../src/db/vault-access';

import { recoveryCopyFixture } from './support/recovery';
import { authRuntime, base, browserSession, client, enableBackupObjects, resource } from './support/persistence';
import { bootstrapBody, deliver, identity, membershipHead, request, transition, vaultBase } from './support/vault';

enableBackupObjects((objects) => objects);

async function strongHeaders(account: Awaited<ReturnType<typeof client>>, authenticatedAt = Date.now()) {
  const session = await browserSession({ ...account.actor.principal, authenticatedAt, secondFactor: 'email' });

  return { cookie: `visomi.sid=${session.cookie}`, 'x-csrf-token': session.csrf };
}

async function setup() {
  const owner = await client();
  const { body: target } = await owner.call('/example/vault/workspaces/setup', 'POST', {});
  const path = vaultBase(target);
  const device = identity();
  const proof = await request(owner, target, device);
  const { primary } = await bootstrapBody(device, proof);
  const head = await verifyMembershipRecord(membershipCrypto, primary);

  const challenge = async (current = head) => {
    const recovery = identity(device.encryption);
    const recoveryProof = await request(owner, target, recovery);
    const delivery = deliver(recoveryProof);
    const record = await transition(device, current, {
      kind: 'approve',
      memberKind: 'recovery',
      proof: recoveryProof,
      delivery,
    });
    const copy = recoveryCopyFixture(record, device.keys.signing);

    return { record, copy, recovery };
  };
  const download = async (account = owner, authenticatedAt = Date.now(), destination = path, body = {}) => {
    const headers = await strongHeaders(account, authenticatedAt);

    return account.call(`${destination}/recovery-copies`, 'POST', body, headers);
  };
  const stored = () =>
    resource.db.select().from(vaultSchema.recoveryCopies).where(eq(vaultSchema.recoveryCopies.scopeId, target.scopeId));

  return { owner, target, device, primary, path, challenge, download, stored };
}

it.each(['before approval', 'during approval'] as const)(
  'preserves a recovery-signed approval challenge when authentication expires %s',
  async (when) => {
    const f = await setup();
    const backup = await f.challenge();

    await expect(
      f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
        primary: f.primary,
        recovery: backup.record,
        recoveryCopy: backup.copy,
      }),
    ).resolves.toMatchObject({ status: 200 });

    const head = await membershipHead(f.owner, f.target);
    const proof = await request(f.owner, f.target, identity(f.device.encryption));
    const approval = await transition(backup.recovery, head, {
      kind: 'approve',
      memberKind: 'device',
      proof,
      delivery: deliver(proof),
    });
    const roster = await f.owner.call(`${f.path}/devices`);
    const copies = await f.stored();
    const approve = async (authenticatedAt?: number) => {
      const headers = await strongHeaders(f.owner, authenticatedAt);

      return f.owner.call(`${f.path}/devices/approve`, 'POST', approval, headers);
    };

    const now = Date.now();
    const maxAge = authRuntime.config.freshMaxAge;
    const readRegistry = VaultAccess.prototype.registry;
    const registry = vi.spyOn(VaultAccess.prototype, 'registry');
    const clock = vi.spyOn(Date, 'now');

    if (when === 'during approval') {
      registry.mockImplementationOnce(function (this: VaultAccess, ...args) {
        clock.mockReturnValue(now + maxAge + 1000);

        return readRegistry.apply(this, args);
      });
    }

    try {
      await expect(approve(when === 'during approval' ? now : now - maxAge - 1000)).resolves.toMatchObject({
        status: 401,
        body: { error: 'reauthentication_required' },
      });
    } finally {
      clock.mockRestore();
      registry.mockRestore();
    }

    await expect(f.owner.call(`${f.path}/devices`)).resolves.toEqual(roster);

    await expect(f.stored()).resolves.toEqual(copies);

    const [challenge] = await resource.db
      .select({ consumedAt: vaultSchema.keyChallenges.consumedAt })
      .from(vaultSchema.keyChallenges)
      .where(eq(vaultSchema.keyChallenges.id, proof.requestId));

    expect(challenge.consumedAt).toBeNull();

    await expect(approve()).resolves.toMatchObject({ status: 200, body: { epoch: head.pin.epoch + 1 } });

    await expect(approve()).resolves.toMatchObject({ status: 400, body: { error: 'device_challenge_invalid' } });
  },
);

it.each(['revoke', 'rotate', 'replace-recovery'] as const)(
  'requires strong authentication for a recovery-signed %s without changing membership or copies',
  async (action) => {
    const f = await setup();
    const retired = await f.challenge();

    await expect(
      f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
        primary: f.primary,
        recovery: retired.record,
        recoveryCopy: retired.copy,
      }),
    ).resolves.toMatchObject({ status: 200 });

    const initial = await membershipHead(f.owner, f.target);
    const backup = await f.challenge(initial);

    await expect(
      f.owner.call(`${f.path}/devices/approve`, 'POST', { ...backup.record, recoveryCopy: backup.copy }),
    ).resolves.toMatchObject({ status: 200 });

    const head = await membershipHead(f.owner, f.target);
    const revoke = await transition(action === 'revoke' ? backup.recovery : f.device, head, {
      kind: 'revoke',
      deviceIds: [retired.recovery.id],
    });
    const revoked = await verifyMembershipRecord(membershipCrypto, revoke, head);
    const rotate = await transition(backup.recovery, revoked, {
      kind: 'rotate',
      deliveries: [...revoked.members.values()].map(({ challenge }) => deliver(challenge, 2)),
    });

    if (action === 'rotate') {
      await expect(f.owner.call(`${f.path}/devices/revoke`, 'POST', revoke)).resolves.toMatchObject({ status: 200 });
    }

    const body = { revoke, rotate, 'replace-recovery': { revoke, rotate } }[action];
    const roster = await f.owner.call(`${f.path}/devices`);
    const copies = await f.stored();
    const submit = async (authenticatedAt?: number) => {
      const headers = await strongHeaders(f.owner, authenticatedAt);

      return f.owner.call(`${f.path}/devices/${action}`, 'POST', body, headers);
    };

    await expect(submit(Date.now() - authRuntime.config.freshMaxAge - 1000)).resolves.toMatchObject({
      status: 401,
      body: { error: 'reauthentication_required' },
    });

    await expect(f.owner.call(`${f.path}/devices`)).resolves.toEqual(roster);

    await expect(f.stored()).resolves.toEqual(copies);

    await expect(submit()).resolves.toMatchObject({
      status: 200,
      body: { epoch: action === 'revoke' ? revoke.payload.epoch : rotate.payload.epoch },
    });
  },
);

it('limits recovery copy retrieval before opening the scope transaction', async () => {
  const f = await setup();
  const backup = await f.challenge();

  await expect(
    f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
      primary: f.primary,
      recovery: backup.record,
      recoveryCopy: backup.copy,
    }),
  ).resolves.toMatchObject({ status: 200 });

  const limit = vi.spyOn(authRuntime.flows, 'limit');
  const scope = vi.spyOn(Access.prototype, 'withScope');

  try {
    await expect(f.download()).resolves.toMatchObject({ status: 200 });

    expect(limit).toHaveBeenCalledExactlyOnceWith('vault-recovery-copies', f.owner.actor.principal.id, 5);
    expect(scope).toHaveBeenCalledOnce();
    expect(limit).toHaveBeenCalledBefore(scope);
  } finally {
    limit.mockRestore();
    scope.mockRestore();
  }
});

it.each(['owner', 'scope', 'identity', 'origin', 'checkpoint', 'epoch', 'signer', 'signing key'] as const)(
  'rejects a copy with the wrong %s without committing enrollment',
  async (wrong) => {
    const f = await setup();
    const { record, copy } = await f.challenge();
    const id = crypto.randomUUID();

    switch (wrong) {
      case 'owner':
        copy.recipient.ownerId = id;
        break;
      case 'scope':
        copy.recipient.key.scope.tenantId = id;
        break;
      case 'identity':
        copy.recipient.deviceId = id;
        break;
      case 'origin':
        copy.origin = 'https://other.example.test';
        break;
      case 'epoch':
        copy.membership.epoch += 1;
        break;
      case 'checkpoint':
        copy.membership.checkpoint = Buffer.alloc(32).toString('base64url');
        break;
      case 'signer':
        copy.signer.deviceId = id;
        break;
      case 'signing key':
        copy.signer.signing = Buffer.alloc(91).toString('base64url');
        break;
    }

    await expect(
      f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
        primary: f.primary,
        recovery: record,
        recoveryCopy: copy,
      }),
    ).resolves.toMatchObject({ status: 400, body: { error: 'request_invalid' } });

    await expect(f.owner.call(`${f.path}/devices`)).resolves.toMatchObject({ status: 409 });

    await expect(f.stored()).resolves.toHaveLength(0);
  },
);

it('rejects a copy without a recovery approval and rolls back device enrollment', async () => {
  const f = await setup();
  const { copy } = await f.challenge();

  await expect(
    f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
      primary: f.primary,
      recoveryCopy: copy,
    }),
  ).resolves.toMatchObject({ status: 400, body: { error: 'device_proof_invalid' } });

  await expect(f.owner.call(`${f.path}/devices/bootstrap`, 'POST', { primary: f.primary })).resolves.toMatchObject({
    status: 200,
  });

  const proof = await request(f.owner, f.target, identity(f.device.encryption));
  const head = await membershipHead(f.owner, f.target);
  const approval = await transition(f.device, head, {
    kind: 'approve',
    memberKind: 'device',
    proof,
    delivery: deliver(proof),
  });
  const invalid = recoveryCopyFixture(approval, f.device.keys.signing);

  await expect(
    f.owner.call(`${f.path}/devices/approve`, 'POST', {
      ...approval,
      recoveryCopy: invalid,
    }),
  ).resolves.toMatchObject({ status: 400, body: { error: 'request_invalid' } });

  await expect(f.owner.call(`${f.path}/devices`)).resolves.toMatchObject({
    status: 200,
    body: { epoch: head.pin.epoch },
  });

  await expect(f.stored()).resolves.toHaveLength(0);
});

it('stores the copy with the approval, keeps legacy approval compatible, gates reads and deletes on revoke', async () => {
  const f = await setup();
  const first = await f.challenge();

  await expect(
    f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
      primary: f.primary,
      recovery: first.record,
      recoveryCopy: first.copy,
    }),
  ).resolves.toMatchObject({ status: 200 });

  await expect(f.stored()).resolves.toHaveLength(1);

  const head = await membershipHead(f.owner, f.target);
  const legacy = await f.challenge(head);

  await expect(f.owner.call(`${f.path}/devices/approve`, 'POST', legacy.record)).resolves.toMatchObject({
    status: 200,
  });

  await expect(f.stored()).resolves.toHaveLength(1);

  const preflight = '/example/vault/recovery-authentication';

  await expect(f.owner.call(preflight)).resolves.toMatchObject({ status: 401 });

  await expect(f.owner.call(`${f.path}/recovery-copies`, 'POST', {})).resolves.toMatchObject({ status: 401 });

  const recent = await browserSession({
    ...f.owner.actor.principal,
    authenticatedAt: Date.now(),
    secondFactor: 'email',
  });

  await expect(
    f.owner.call(preflight, 'GET', undefined, { cookie: `visomi.sid=${recent.cookie}` }),
  ).resolves.toMatchObject({
    status: 200,
    body: { confirmed: true },
    cache: 'no-store',
  });

  const other = await client();

  await expect(f.download(other)).resolves.toMatchObject({ status: 403 });

  const otherId = other.actor.principal.id;
  const tenant = { tenantId: f.target.tenantId, scopeId: f.target.tenantId };

  await expect(
    f.owner.call(`${base(tenant)}/members`, 'PUT', { userId: otherId, active: true }),
  ).resolves.toMatchObject({ status: 200 });

  await expect(
    f.owner.call(`${base(f.target)}/grants`, 'PUT', { userId: otherId, role: 'viewer' }),
  ).resolves.toMatchObject({ status: 200 });

  await expect(f.download(other)).resolves.toMatchObject({ status: 200, body: { copies: [] } });

  await expect(f.download(f.owner, Date.now() - 360_000)).resolves.toMatchObject({ status: 401 });

  await expect(f.download()).resolves.toMatchObject({
    status: 200,
    body: { copies: [first.copy] },
    cache: 'private, no-store',
  });

  const current = await membershipHead(f.owner, f.target);
  const revoke = await transition(f.device, current, { kind: 'revoke', deviceIds: [first.recovery.id] });

  await expect(f.owner.call(`${f.path}/devices/revoke`, 'POST', revoke)).resolves.toMatchObject({ status: 200 });

  await expect(f.stored()).resolves.toHaveLength(0);

  await expect(f.download()).resolves.toMatchObject({ status: 200, body: { copies: [] } });
});

it.each(['freeze', 'vault deletion', 'account deletion'] as const)('deletes the copy on %s', async (action) => {
  const f = await setup();
  const { record, copy, recovery } = await f.challenge();

  await expect(
    f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
      primary: f.primary,
      recovery: record,
      recoveryCopy: copy,
    }),
  ).resolves.toMatchObject({ status: 200 });

  await expect(f.stored()).resolves.toHaveLength(1);

  if (action === 'freeze') {
    await resource.db
      .update(vaultSchema.keyDevices)
      .set({ removalRequested: true })
      .where(eq(vaultSchema.keyDevices.id, recovery.id));
  } else if (action === 'vault deletion') {
    await resource.db
      .update(persistenceSchema.scopes)
      .set({ deletingBackup: true })
      .where(eq(persistenceSchema.scopes.id, f.target.scopeId));
  } else {
    await resource.db.delete(authSchema.users).where(eq(authSchema.users.id, f.owner.actor.principal.id));
  }

  await expect(f.stored()).resolves.toHaveLength(0);
});

it('counts scope denials toward the download limit across fresh sessions for the same account', async () => {
  const f = await setup();

  const foreign = await setup();

  await expect(f.download(f.owner, Date.now(), foreign.path)).resolves.toMatchObject({ status: 403 });

  for (let i = 0; i < 4; i++) {
    await expect(f.download(f.owner, Date.now(), f.path, { unexpected: true })).resolves.toMatchObject({ status: 400 });

    await expect(f.download()).resolves.toMatchObject({ status: 200, cache: 'private, no-store' });
  }

  await expect(f.download()).resolves.toMatchObject({ status: 429 });
});

it.each(['success', 'invalid rotation', 'last stored backup', 'frozen backup'] as const)(
  'handles atomic replacement and replay (%s)',
  async (outcome) => {
    const f = await setup();
    const old = await f.challenge();

    await expect(
      f.owner.call(`${f.path}/devices/bootstrap`, 'POST', {
        primary: f.primary,
        recovery: old.record,
        recoveryCopy: old.copy,
      }),
    ).resolves.toMatchObject({ status: 200 });

    const initial = await membershipHead(f.owner, f.target);
    const replacement = await f.challenge(initial);

    await expect(
      f.owner.call(`${f.path}/devices/approve`, 'POST', {
        ...replacement.record,
        ...(outcome === 'last stored backup' ? {} : { recoveryCopy: replacement.copy }),
      }),
    ).resolves.toMatchObject({ status: 200 });

    if (outcome === 'success') {
      const download = await f.download();

      expect(download.body).toMatchObject({ copies: [replacement.copy, old.copy] });
    }

    const before = await membershipHead(f.owner, f.target);
    const revoke = await transition(f.device, before, { kind: 'revoke', deviceIds: [old.recovery.id] });
    const revoked = await verifyMembershipRecord(membershipCrypto, revoke, before);
    const rotate = await transition(f.device, revoked, {
      kind: 'rotate',
      deliveries: [...revoked.members.values()].map(({ challenge }) => deliver(challenge, 2)),
    });
    const path = `${f.path}/devices/replace-recovery`;

    if (outcome === 'success') {
      for (const invalid of [
        { revoke: rotate, rotate },
        { revoke, rotate: revoke },
        {
          revoke: {
            ...revoke,
            payload: {
              ...revoke.payload,
              change: {
                kind: 'revoke',
                deviceIds: [old.recovery.id, replacement.recovery.id],
              },
            },
          },
          rotate,
        },
      ]) {
        await expect(f.owner.call(path, 'POST', invalid)).resolves.toMatchObject({ status: 400 });
      }
    } else if (outcome === 'frozen backup') {
      await resource.db
        .update(vaultSchema.keyDevices)
        .set({ removalRequested: true })
        .where(eq(vaultSchema.keyDevices.id, old.recovery.id));
    } else if (outcome === 'invalid rotation') {
      rotate.signature = Buffer.alloc(64).toString('base64url');
    }

    const response = await f.owner.call(path, 'POST', { revoke, rotate });

    if (outcome === 'success') {
      expect(response).toMatchObject({
        status: 200,
        body: { phase: 'ready', generation: 2, epoch: before.pin.epoch + 2 },
      });

      const result = await f.owner.call(`${f.path}/devices`);
      const { records } = z.object({ membership: membershipLogSchema }).parse(result.body).membership;

      expect(records.slice(-2).map(({ next }) => next)).toEqual([revoke.next, rotate.next]);
      const copies = await f.stored();

      expect(copies.map(({ deviceId }) => deviceId)).toEqual([replacement.recovery.id]);

      const replay = await f.owner.call(path, 'POST', { revoke, rotate });
      const current = await membershipHead(f.owner, f.target);

      expect(replay.status).toBe(403);
      expect(current.pin.checkpoint).toBe(rotate.next);
    } else {
      const current = await membershipHead(f.owner, f.target);
      const copies = await f.stored();
      const roster = await f.owner.call(`${f.path}/devices`);

      const status = { 'invalid rotation': 400, 'last stored backup': 409, 'frozen backup': 403 };

      expect(response.status).toBe(status[outcome]);
      expect(current.pin).toEqual(before.pin);
      expect(copies.some(({ deviceId }) => deviceId === old.recovery.id)).toBe(outcome !== 'frozen backup');
      expect(roster.body).toMatchObject({ phase: 'ready' });
    }
  },
);
