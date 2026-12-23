import { expect, it, vi } from 'vitest';
import type { RecoveryCopy } from '@visomi-stack/shared-db';

import { readRecoveryCopy, writeRecoveryCopy } from '../src/lib/vault/recovery-copy';
import { generateRecoveryPassphrase } from '../src/lib/vault/recovery-phrase';
import { effLargeWordlist } from '../src/lib/vault/eff-large-wordlist';
import { encodeBytes } from '../src/lib/crypto/cipher';

const ownerId = crypto.randomUUID();
const origin = 'https://vault.example.test';
const key = {
  product: 'synthetic',
  domain: 'private-resources',
  generation: 2,
  scope: { kind: 'resource', tenantId: crypto.randomUUID(), resourceId: crypto.randomUUID(), groupId: null },
} as const;
const random = (size: number) => encodeBytes(crypto.getRandomValues(new Uint8Array(size)));
const binding: Pick<RecoveryCopy, 'origin' | 'recipient' | 'signer' | 'membership'> = {
  origin,
  recipient: {
    key,
    ownerId,
    deviceId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    challenge: random(32),
    fingerprint: random(32),
    encryption: random(422),
  },
  signer: { deviceId: crypto.randomUUID(), signing: random(91) },
  membership: { epoch: 4, checkpoint: random(32) },
};
const expected = { key, origin, ownerId };

it('generates 12 words, retains no words in the copy, and accepts case and whitespace', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const { copy, passphrase } = await writeRecoveryCopy(binding, bytes);
  const words = passphrase.split(' ');
  const normalized = `  ${words.join('   \t').toUpperCase()}  `;

  expect(words.length).toBe(12);
  expect(words.every((word) => effLargeWordlist.includes(word))).toBe(true);
  expect(JSON.stringify(copy).includes(passphrase)).toBe(false);

  await expect(readRecoveryCopy(copy, expected, normalized)).resolves.toEqual({
    bytes,
    recipient: binding.recipient,
    signer: binding.signer,
    pin: binding.membership,
  });

  const second = await writeRecoveryCopy(binding, bytes);

  expect(second.copy.salt).not.toBe(copy.salt);
  expect(second.copy.nonce).not.toBe(copy.nonce);

  await expect(readRecoveryCopy(copy, expected, second.passphrase)).rejects.toMatchObject({
    code: 'recovery-required',
  });
});

it('authenticates the enrolled identity, recipient pins, generation, checkpoint, epoch and origin', async () => {
  const { copy, passphrase } = await writeRecoveryCopy(binding, new Uint8Array([1, 2, 3, 4]));
  const changes = [
    { ...copy, format: 'visomi.invalid' },
    { ...copy, version: 2 },
    { ...copy, salt: random(16) },
    { ...copy, nonce: random(12) },
    { ...copy, ciphertext: random(copy.identityBytes + 16) },
    { ...copy, identityBytes: copy.identityBytes + 1, ciphertext: random(copy.identityBytes + 17) },
    { ...copy, origin: 'https://other.example.test' },
    { ...copy, recipient: { ...copy.recipient, ownerId: crypto.randomUUID() } },
    {
      ...copy,
      recipient: { ...copy.recipient, key: { ...key, scope: { ...key.scope, resourceId: crypto.randomUUID() } } },
    },
    { ...copy, recipient: { ...copy.recipient, key: { ...key, generation: 3 } } },
    { ...copy, recipient: { ...copy.recipient, key: { ...key, product: 'other' } } },
    { ...copy, recipient: { ...copy.recipient, key: { ...key, domain: 'other' } } },
    { ...copy, recipient: { ...copy.recipient, requestId: crypto.randomUUID() } },
    { ...copy, recipient: { ...copy.recipient, fingerprint: random(32) } },
    { ...copy, recipient: { ...copy.recipient, encryption: random(422) } },
    { ...copy, signer: { ...copy.signer, deviceId: crypto.randomUUID() } },
    { ...copy, recipient: { ...copy.recipient, deviceId: crypto.randomUUID() } },
    { ...copy, recipient: { ...copy.recipient, challenge: random(32) } },
    { ...copy, signer: { ...copy.signer, signing: random(91) } },
    { ...copy, membership: { ...copy.membership, epoch: 5 } },
    { ...copy, membership: { ...copy.membership, checkpoint: random(32) } },
  ];

  for (const altered of changes) {
    await expect(
      readRecoveryCopy(
        altered,
        {
          key: altered.recipient.key,
          ownerId: altered.recipient.ownerId,
          origin: altered.origin,
        },
        passphrase,
      ),
    ).rejects.toMatchObject({ code: 'recovery-required' });
  }
}, 30_000);

it('rejects samples at the unbiased cutoff and reaches both ends of the EFF list', () => {
  const samples = [65535, 62208, 0, 7775, 62207, 7776, 2008, 7775, 0, 0, 0, 0, 0, 0];
  const getRandomValues = vi.fn((sample: Uint16Array) => {
    sample[0] = samples.shift()!;

    return sample;
  });

  expect(generateRecoveryPassphrase({ getRandomValues } as unknown as Crypto)).toBe(
    'abacus zoom zoom abacus drop-down zoom abacus abacus abacus abacus abacus abacus',
  );
  expect(getRandomValues).toHaveBeenCalledTimes(14);
});

it('rejects copies from another origin or owner', async () => {
  const { copy, passphrase } = await writeRecoveryCopy(binding, new Uint8Array([42]));

  for (const context of [
    { ...expected, origin: 'https://other.example.test' },
    { ...expected, ownerId: crypto.randomUUID() },
  ]) {
    await expect(readRecoveryCopy(copy, context, passphrase)).rejects.toMatchObject({ code: 'recovery-required' });
  }
});
