import { createHash, randomUUID } from 'node:crypto';

import { verifyRegistrationResponse } from '@simplewebauthn/server';
import { authenticator } from '@visomi-stack/dev-testing';
import { describe, expect, it } from 'vitest';

import { Passkeys } from '../src/auth/passkeys/service';
import { authConfig } from '../src/auth/shared/config';

import { config, current, flow, session, storage, user } from './support/auth-state';
import { authService } from './support/injection';

const challenge = 'synthetic_options_challenge';
const androidOrigin = `android:apk-key-hash:${Buffer.alloc(32, 1).toString('base64url')}`;
const otherAndroidOrigin = `android:apk-key-hash:${Buffer.alloc(32, 2).toString('base64url')}`;
const authOrigin = 'https://auth.example.test';
const vaultOrigin = 'https://vault.example.test';
const appOrigin = 'https://app.example.test';
const split = authConfig({
  ...config,
  origin: authOrigin,
  rpId: 'example.test',
  destinations: { app: appOrigin, vault: vaultOrigin },
});
const single = authConfig({ ...config, origin: appOrigin, rpId: 'app.example.test', singleOrigin: true });

describe.each([
  {
    mode: 'split',
    purpose: 'sign-in',
    deployment: split,
    origin: authOrigin,
    rpId: split.rpId,
    otherWebOrigin: vaultOrigin,
  },
  {
    mode: 'split',
    purpose: 'vault-unlock',
    deployment: split,
    origin: vaultOrigin,
    rpId: 'vault.example.test',
    otherWebOrigin: authOrigin,
  },
  {
    mode: 'single',
    purpose: 'vault-unlock',
    deployment: single,
    origin: appOrigin,
    rpId: single.rpId,
    otherWebOrigin: authOrigin,
  },
] as const)('$mode mode $purpose passkey origins', ({ purpose, deployment, origin, rpId, otherWebOrigin }) => {
  it.each([
    { name: 'the configured Android origin', clientOrigin: androidOrigin, allowed: true, webOnly: false },
    { name: 'the ceremony web origin', clientOrigin: origin, allowed: true, webOnly: false },
    { name: 'an unlisted Android origin', clientOrigin: otherAndroidOrigin, allowed: false, webOnly: false },
    { name: 'the other ceremony web origin', clientOrigin: otherWebOrigin, allowed: false, webOnly: false },
    { name: 'the web origin without an allowlist', clientOrigin: origin, allowed: true, webOnly: true },
    { name: 'an Android origin without an allowlist', clientOrigin: androidOrigin, allowed: false, webOnly: true },
  ])(
    'verifies registration and authentication from $name according to the allowlist',
    async ({ clientOrigin, allowed, webOnly }) => {
      const trusted = authConfig({
        ...deployment,
        androidPasskeyOrigins: webOnly ? undefined : [androidOrigin],
      });
      const vault = purpose === 'vault-unlock';
      const device = authenticator();
      const pending = {
        ...flow,
        subjectId: user.id,
        challengeHash: createHash('sha256').update(challenge).digest('hex'),
      };
      const records = vault ? [[user], [session], [session], []] : [[session], [], [], [user]];
      const enrollment = authService(Passkeys, storage([[session], [pending], ...records]).db, trusted);
      const registration = device.register(challenge, clientOrigin, rpId);
      const result = vault
        ? enrollment.register(session.sid, pending.id, registration, { vaultOwner: current })
        : enrollment.register(session.sid, pending.id, registration, undefined);
      const invalid = { status: 400, code: 'passkey_invalid', message: 'passkey_invalid' };

      if (allowed) {
        await expect(result).resolves.toEqual(vault ? undefined : expect.objectContaining({ id: user.id }));
      } else {
        await expect(result).rejects.toMatchObject(invalid);
      }

      // Seed a registered credential so every assertion tests its own origin even if registration was rejected.
      const registered = await verifyRegistrationResponse({
        response: device.register(challenge, origin, rpId),
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
      });
      const { id, publicKey, counter, transports } = registered.registrationInfo!.credential;
      const credential = {
        id: randomUUID(),
        userId: user.id,
        credentialId: id,
        publicKey: Buffer.from(publicKey).toString('base64url'),
        counter,
        transports,
        backupEligible: false,
      };
      const rows = vault ? [[user], [session], [credential]] : [[credential], [user], [session], [credential]];
      const access = authService(Passkeys, storage([[session], [pending], ...rows]).db, trusted);
      const assertion = device.authenticate(challenge, clientOrigin, rpId);
      const verified = vault
        ? access.verifyVaultAuthentication(session.sid, current, pending.id, assertion)
        : access.authenticate(session.sid, pending.id, assertion);

      if (allowed) {
        await expect(verified).resolves.toEqual(
          vault ? undefined : expect.objectContaining({ id: user.id, credentialId: credential.id }),
        );
      } else {
        await expect(verified).rejects.toMatchObject(invalid);
      }
    },
  );
});

it('requires a configured vault surface even with an Android origin allowlist', async () => {
  const trusted = authConfig({ ...config, androidPasskeyOrigins: [androidOrigin] });
  const passkeys = authService(Passkeys, storage().db, trusted);

  await expect(passkeys.vaultAuthenticationOptions(session.sid, current)).rejects.toMatchObject({
    status: 404,
    code: 'not_found',
  });
});
