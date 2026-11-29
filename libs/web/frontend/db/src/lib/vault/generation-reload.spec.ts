import { expect, it } from 'vitest';
import {
  keyDomainId,
  membershipRecipient,
  type DataContext,
  type DeviceChallenge,
  type VaultStorage,
  type WrappedKey,
  type WrappingContext,
} from '@visomi-stack/shared-db';

import { encodeBytes, WebCryptoCipher } from '../crypto/cipher';
import { membershipCrypto, WebCryptoDevices } from '../crypto/devices';

import { BrowserVault } from './browser-vault';
import { PinUnlock, createPinMethodId } from './pin';

const encoder = new TextEncoder();

function localStorage() {
  const wrappers = new Map<string, WrappedKey>();
  const storage: VaultStorage = {
    getKey: async (id) => wrappers.get(id),
    putKey: async (id, wrapper) => {
      if (wrappers.has(id)) {
        throw new Error('duplicate wrapper');
      }

      wrappers.set(id, wrapper);
    },
    reserveEncryption: async () => undefined,
    getUnit: async () => undefined,
    putUnit: async () => undefined,
    deleteKey: async (id) => {
      wrappers.delete(id);
    },
    restore: async () => {
      throw new Error('unexpected whole-scope restore');
    },
    close: () => undefined,
  };

  return { storage, wrappers };
}

function note(binding: WrappingContext): DataContext {
  return {
    key: binding.key,
    objectId: crypto.randomUUID(),
    target: binding.key.scope,
    kind: 'record',
    revision: 1,
    schemaVersion: 1,
    previousCheckpoint: null,
  };
}

it.each(['rotating', 'surviving', 'recovered'] as const)(
  'unlocks generation two and reads retained history with a fresh PIN vault on the %s device',
  async (role) => {
    const ownerId = crypto.randomUUID();
    const binding: WrappingContext = {
      ownerId,
      deviceId: crypto.randomUUID(),
      origin: 'https://synthetic.example.test',
      method: 'pin-argon2id',
      methodId: createPinMethodId(crypto),
      key: {
        product: 'synthetic-example',
        domain: 'private-resources',
        scope: { kind: 'resource', tenantId: crypto.randomUUID(), groupId: null, resourceId: crypto.randomUUID() },
        generation: 1,
      },
    };
    const next = { ...binding, key: { ...binding.key, generation: 2 } };
    const oldKey = crypto.getRandomValues(new Uint8Array(32));
    const newKey = crypto.getRandomValues(new Uint8Array(32));
    const cipher = new WebCryptoCipher(crypto);
    const oldNote = note(binding);
    const newNote = note(next);
    const before = encoder.encode('synthetic note before rotation');
    const after = encoder.encode('synthetic note after rotation');
    const source = await cipher.importDataKey(oldKey);
    const oldEnvelope = await cipher.seal(source, oldNote, before);
    const { storage, wrappers } = localStorage();
    const newVault = () =>
      new BrowserVault(ownerId, storage, new PinUnlock(async () => encoder.encode('048261')), cipher);
    const opened = newVault();

    try {
      if (role !== 'recovered') {
        await opened.install(binding, oldKey);
      }

      if (role === 'rotating') {
        await opened.advanceGeneration(next, newKey);
      } else {
        const devices = new WebCryptoDevices(crypto);
        const identity = await devices.createIdentity();
        const keys = await devices.publicKeys(identity);
        const challenge: DeviceChallenge = {
          format: 'visomi.device-enrollment',
          version: 1,
          key: role === 'recovered' ? next.key : binding.key,
          ownerId,
          deviceId: binding.deviceId,
          requestId: crypto.randomUUID(),
          challenge: encodeBytes(crypto.getRandomValues(new Uint8Array(32))),
          expiresAt: '2030-01-01T00:00:00.000Z',
          keys,
        };
        const recipient = await membershipRecipient(membershipCrypto(crypto), challenge, next.key);
        const delivery = await devices.seal(newKey, recipient);
        const delivered = await devices.open(identity.encryption.privateKey, recipient, delivery);

        try {
          if (role === 'surviving') {
            await opened.advanceGeneration(next, delivered);
          } else {
            await opened.install(next, delivered);

            const historical = { ...recipient, key: binding.key };
            const grant = await devices.seal(oldKey, historical);
            const restored = await devices.open(identity.encryption.privateKey, historical, grant);

            try {
              await opened.installHistory(binding.key, restored);
            } finally {
              restored.fill(0);
            }
          }
        } finally {
          delivered.fill(0);
        }
      }

      const newEnvelope = await opened.encrypt(newNote, after);

      opened.close();
      const persisted = wrappers.get(keyDomainId(ownerId, next.key));

      expect(persisted?.context).toEqual(next);
      expect(wrappers.size).toBe(2);
      const reloaded = newVault();

      try {
        expect(reloaded.state).toBe('locked');

        await reloaded.unlock(persisted!.context);

        await expect(reloaded.decrypt(oldNote, oldEnvelope)).resolves.toEqual(before);

        await expect(reloaded.decrypt(newNote, newEnvelope)).resolves.toEqual(after);

        await expect(reloaded.encrypt(oldNote, before)).rejects.toThrow();
      } finally {
        reloaded.close();
      }
    } finally {
      opened.close();
      oldKey.fill(0);
      newKey.fill(0);
    }
  },
);
