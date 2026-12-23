import {
  deviceChallengeSchema,
  verifyMembershipRecord,
  type DeviceChallenge,
  type WrappingContext,
} from '@visomi-stack/shared-db';
import { encodeBytes, membershipCrypto, WebCryptoDevices, type DeviceCustody } from '@visomi-stack/web-frontend-db';

import type { VaultSession } from '../shared/vault/vault-session';

import { prepareCheckpointRecovery, readRecoveryWords } from './example-vault-recovery';

import type { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';

const binding: WrappingContext = {
  origin: 'https://vault.example.test',
  ownerId: crypto.randomUUID(),
  deviceId: crypto.randomUUID(),
  method: 'passkey-prf',
  methodId: 'AQ',
  key: {
    product: 'synthetic',
    domain: 'notes',
    generation: 1,
    scope: { kind: 'resource', tenantId: crypto.randomUUID(), groupId: null, resourceId: crypto.randomUUID() },
  },
};

async function setup() {
  const devices = new WebCryptoDevices(crypto);
  const approver = await devices.createIdentity();
  const custody = {
    publicKeys: () => devices.publicKeys(approver),
    signMembership: devices.signMembership.bind(devices, approver),
  } as DeviceCustody;
  const api = {
    vault: async (_path: string, request: Pick<DeviceChallenge, 'deviceId' | 'keys'>) => ({
      format: 'visomi.device-enrollment',
      version: 1,
      key: binding.key,
      ownerId: binding.ownerId,
      requestId: crypto.randomUUID(),
      challenge: encodeBytes(crypto.getRandomValues(new Uint8Array(32))),
      expiresAt: new Date(Date.now() + 30000).toISOString(),
      ...request,
    }),
  } as DatabaseHttp;
  const keys = await custody.publicKeys();
  const request = { deviceId: binding.deviceId, keys };
  const raw = await api.vault('/synthetic', request);
  const proof = await devices.prove(approver, deviceChallengeSchema.parse(raw));
  const bootstrap = await custody.signMembership({
    ownerId: binding.ownerId,
    signer: binding.deviceId,
    key: binding.key,
    epoch: 1,
    previous: null,
    change: { kind: 'bootstrap', proof, memberKind: 'device' },
  });
  const runtime = membershipCrypto(crypto);
  const head = await verifyMembershipRecord(runtime, bootstrap);
  const dataKey = crypto.getRandomValues(new Uint8Array(32));
  const { copy, passphrase, record } = await prepareCheckpointRecovery(api, '/synthetic', {} as VaultSession, {
    binding,
    custody,
    head,
    signal: new AbortController().signal,
    initialKey: dataKey,
  });
  const approval = record.payload.change;

  if (approval.kind !== 'approve') {
    throw new Error('Expected a recovery approval');
  }

  const verified = await verifyMembershipRecord(runtime, record, head);
  const signer = { deviceId: binding.deviceId, signing: keys.signing };

  return { copy, passphrase, approval, signer, devices, dataKey, pin: verified.pin };
}

it('opens the signed delivery using the pins and nonextractable identity restored from the words', async () => {
  const { copy, passphrase, approval, signer, devices, dataKey, pin } = await setup();
  const api = { vault: async () => ({ copies: [copy] }) } as unknown as DatabaseHttp;
  const restored = await readRecoveryWords(api, '/vault', binding, passphrase, new AbortController().signal);

  expect(restored.signer).toEqual(signer);
  expect(restored.recipient).toEqual(approval.delivery.binding);
  expect(restored.pin).toEqual(pin);
  expect(restored.identity.signing.privateKey.extractable).toBe(false);
  expect(restored.identity.encryption.privateKey.extractable).toBe(false);

  await expect(
    devices.open(restored.identity.encryption.privateKey, restored.recipient, approval.delivery),
  ).resolves.toEqual(dataKey);
}, 15_000);
