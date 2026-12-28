import { Location } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { VaultError, type DeviceProof, type SigningPin } from '@visomi-stack/shared-db';
import { WebCryptoDevices, encodeBytes } from '@visomi-stack/web-frontend-db';
import { afterEach, expect, it, vi } from 'vitest';

import { ClientDatabase } from '../shared/db/database';
import { UnlockCapabilities } from '../shared/vault/unlock-capabilities';
import { VaultSession } from '../shared/vault/vault-session';

import { ExamplePairingEnrollment } from './example-pairing-enrollment';
import { vaultReviewParams } from './example-contracts';
import { ExamplePairingDraft } from './example-pairing-draft';
import { ExamplePairingExchange, PairingCodeReadUnavailable } from './example-pairing-exchange';
import { ExampleVaultPairing } from './example-vault-pairing';

import { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';
import { Session } from '@visomi-stack/web-angular/app/auth/session/session';
import { AuthNavigation } from '@visomi-stack/web-angular/app/auth/shared/navigation';

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const bytes = (length: number) => encodeBytes(new Uint8Array(length));
const target = { tenantId: id(1), scopeId: id(2), objectId: id(3) };
const signer: SigningPin = { deviceId: id(4), signing: bytes(91), membership: { epoch: 1, checkpoint: bytes(32) } };
const proof = {
  format: 'visomi.device-enrollment',
  version: 1,
  ownerId: id(5),
  deviceId: id(6),
  requestId: id(7),
  challenge: bytes(32),
  expiresAt: '2030-01-01T00:00:00.000Z',
  key: {
    product: 'test',
    domain: 'private-resources',
    scope: { kind: 'resource', tenantId: target.tenantId, groupId: id(8), resourceId: target.scopeId },
    generation: 1,
  },
  keys: { signing: bytes(91), encryption: bytes(422) },
  proof: bytes(64),
} as const satisfies DeviceProof;

afterEach(() => vi.restoreAllMocks());

it('matches the inbox review URL when the requesting device opened a different note', () => {
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: DatabaseHttp, useValue: {} }] });
  const router = TestBed.inject(Router);
  const location = TestBed.inject(Location);
  const drafts = new ExamplePairingDraft(target, window, { router, location }, TestBed.inject(DatabaseHttp));
  const inboxEntry = { ...target, objectId: id(9), requestId: proof.requestId };
  const inbox = router.createUrlTree(['/security'], { queryParams: vaultReviewParams(inboxEntry) });
  const recipient = new URL(drafts.reviewLink(proof));

  expect(recipient.pathname + recipient.search).toBe(location.prepareExternalUrl(router.serializeUrl(inbox)));
  expect(recipient.searchParams.get('objectId')).toBe(target.scopeId);
  expect(recipient.searchParams.get('requestId')).toBe(proof.requestId);
});

async function setup(recipient = false) {
  const cancellation = new AbortController();
  const api = { vault: vi.fn().mockResolvedValue(proof) };
  const openAuth = vi.fn();

  const roster = vi.spyOn(ExamplePairingEnrollment.prototype, 'roster').mockResolvedValue({
    key: proof.key,
    epoch: 1,
    phase: 'ready',
    membership: { ownerId: proof.ownerId, records: [] },
    devices: [],
  });

  const context = {
    key: proof.key,
    ownerId: proof.ownerId,
    deviceId: signer.deviceId,
    origin: 'http://localhost',
    method: 'pin-argon2id',
    methodId: 'synthetic-method',
  } as const;

  vi.spyOn(ExamplePairingEnrollment.prototype, 'registeredBinding').mockResolvedValue(recipient ? undefined : context);

  if (recipient) {
    vi.spyOn(ExamplePairingDraft.prototype, 'resume').mockResolvedValue({
      context: { ...context, deviceId: proof.deviceId },
      proof,
      fingerprint: 'synthetic-fingerprint',
      token: '',
      reviewLink: 'https://example.test/security',
      authenticatedSigner: undefined,
    });
  }

  vi.spyOn(WebCryptoDevices.prototype, 'verify').mockResolvedValue(true);

  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      ExampleVaultPairing,
      { provide: AuthNavigation, useValue: { openAuth } },
      { provide: AuthHttp, useValue: { request: vi.fn().mockResolvedValue({ credentialIds: [] }) } },
      { provide: DatabaseHttp, useValue: api },
      { provide: ClientDatabase, useValue: { replica: vi.fn().mockResolvedValue({ close: vi.fn() }) } },
      { provide: UnlockCapabilities, useValue: {} },
      {
        provide: Session,
        useValue: { user: () => ({ id: proof.ownerId }), full: () => true, cancellation: () => cancellation.signal },
      },
      {
        provide: VaultSession,
        useValue: {
          cancellation: () => cancellation.signal,
          canResume: () => true,
          openedWithPrimary: () => true,
          requirePrimary: vi.fn(),
          localLatestBinding: async () => (recipient ? undefined : context),
          lockContext: vi.fn(),
        },
      },
    ],
  });

  const pairing = TestBed.inject(ExampleVaultPairing);

  await pairing.initialize(target, 'localhost', true);

  return { pairing, api, roster, openAuth };
}

it('opens the local approver view without downloading a roster before approval', async () => {
  const { pairing, roster } = await setup();

  expect(pairing.approverReady()).toBe(true);
  expect(roster).not.toHaveBeenCalled();
});

it.each(['idle', 'pagehide'] as const)(
  'clears typed recovery words on %s and starts a new ceremony',
  async (trigger) => {
    const { pairing } = await setup(true);

    vi.useFakeTimers();

    try {
      await pairing.selectRecovery();

      const first = pairing.recoveryInputCancellation();

      pairing.recoveryWords.set('abacus');

      if (trigger === 'idle') {
        vi.advanceTimersByTime(300_000);
      } else {
        window.dispatchEvent(new Event('pagehide'));
      }

      expect(first?.aborted).toBe(true);
      expect(pairing.recoveryWords()).toBe('');
      expect(pairing.recoveryMode()).toBe(false);

      await pairing.selectRecovery();

      const next = pairing.recoveryInputCancellation();

      expect(next).not.toBe(first);
      expect(next?.aborted).toBe(false);
      pairing.recoveryWords.set('abacus');
      window.dispatchEvent(new Event('pagehide'));
      expect(next?.aborted).toBe(true);
      expect(pairing.recoveryWords()).toBe('');
      expect(pairing.recoveryMode()).toBe(false);
    } finally {
      await pairing.selectRecovery(false);

      vi.useRealTimers();
    }
  },
);

it('returns to the same vault recovery after approval asks for reauthentication', async () => {
  const { pairing, openAuth } = await setup(true);
  const draft = pairing.pending()!;
  const open = vi.spyOn(ExamplePairingDraft.prototype, 'openRequest');
  const recover = vi
    .spyOn(ExamplePairingEnrollment.prototype, 'recover')
    .mockRejectedValue(new HttpErrorResponse({ status: 401, error: { error: 'reauthentication_required' } }));

  open.mockResolvedValue({
    ...draft,
    custody: { ready: false },
    enrolled: false,
    authority: {},
  } as unknown as Awaited<ReturnType<ExamplePairingDraft['openRequest']>>);

  pairing.pending.set(null);

  await pairing.selectRecovery();

  pairing.recoveryWords.set(Array<string>(12).fill('abacus').join(' '));

  await pairing.request();

  expect(recover).toHaveBeenCalledOnce();
  expect(pairing.recoveryMode()).toBe(true);
  expect(pairing.recoveryVerified()).toBe(false);
  expect(pairing.recoveryReauth()).toBe(true);
  expect(pairing.recoveryWords()).toBe('');

  pairing.reauthenticateRecovery();
  const query = new URLSearchParams({ ...target, sample: 'vault-backup', recover: 'words' });

  expect(openAuth).toHaveBeenCalledExactlyOnceWith('/reauthenticate', `/security?${query}`);
});

it.each([
  ['one two', 'Enter all 12 recovery words.'],
  [
    'abacus abacus ! abacus abacus abacus abacus abacus abacus abacus abacus abacus',
    'Word 3 isn’t on the recovery word list.',
  ],
])('rejects malformed words before consulting the roster or provisioning custody', async (words, message) => {
  const { pairing, api, roster } = await setup(true);

  pairing.restartRequest();

  await pairing.selectRecovery();

  roster.mockClear();
  api.vault.mockClear();
  pairing.recoveryWords.set(words);

  await pairing.request(true);

  expect(pairing.message()).toBe(message);
  expect(roster).not.toHaveBeenCalled();
  expect(api.vault).not.toHaveBeenCalled();
});

it('deletes the server request after reload discards the recipient code', async () => {
  const { pairing, api } = await setup(true);

  expect(pairing.recipientEnd()).toBe('unconfirmed');
  expect(api.vault).toHaveBeenCalledExactlyOnceWith(
    `/tenants/${target.tenantId}/scopes/${target.scopeId}/domains/private-resources/devices/pairing/${proof.requestId}`,
    undefined,
    undefined,
    'DELETE',
  );
});

it('closes an expired or retired review and will load a fresh request', async () => {
  const { pairing, api } = await setup();
  const view = new AbortController().signal;

  api.vault.mockRejectedValueOnce(new HttpErrorResponse({ status: 404, error: { error: 'device_challenge_invalid' } }));

  await pairing.loadReview(proof.requestId, view);

  expect(pairing.reviewFailure()).toBe('ended');
  expect(pairing.reviewProof()).toBeNull();
  api.vault.mockResolvedValueOnce({ ...proof, expiresAt: '2000-01-01T00:00:00.000Z' });

  await pairing.loadReview(proof.requestId, view);

  expect(pairing.reviewFailure()).toBe('ended');
  expect(pairing.reviewProof()).toBeNull();

  await pairing.loadReview(proof.requestId, view);

  expect(pairing.reviewFailure()).toBeNull();
  expect(pairing.reviewProof()).toEqual(proof);
});

it('clears the approver form after the exchange ends and blocks another submission', async () => {
  const { pairing } = await setup();

  vi.spyOn(ExamplePairingEnrollment.prototype, 'approve').mockImplementation(
    async (_proof, _owner, _signal, { verification: verify }) => {
      if (typeof verify === 'function') {
        await verify(signer);
      }

      return 'approved';
    },
  );

  let endExchange!: (error: unknown) => void;
  const outcome = new Promise<void>((_, reject) => {
    endExchange = reject;
  });
  const verify = vi.spyOn(ExamplePairingExchange.prototype, 'authenticateRecipient').mockReturnValue(outcome);

  await pairing.loadReview(proof.requestId, new AbortController().signal);

  const approval = pairing.approveReview('1234 5678');

  expect(pairing.busy()).toBe(true);
  expect(pairing.reviewFailure()).toBeNull();
  endExchange(new VaultError('unavailable'));

  await approval;

  expect(pairing.reviewFailure()).toBe('ended');
  expect(pairing.reviewProof()).toBeNull();
  expect(pairing.busy()).toBe(false);

  await pairing.approveReview('12345678');

  expect(verify).toHaveBeenCalledOnce();
});

it('keeps the current review available after a transient exchange read failure', async () => {
  const { pairing } = await setup();

  vi.spyOn(ExamplePairingEnrollment.prototype, 'approve').mockImplementation(
    async (_proof, _owner, _signal, { verification: verify }) => {
      if (typeof verify === 'function') {
        await verify(signer);
      }

      return 'approved';
    },
  );
  const verify = vi
    .spyOn(ExamplePairingExchange.prototype, 'authenticateRecipient')
    .mockRejectedValueOnce(new PairingCodeReadUnavailable())
    .mockResolvedValueOnce(undefined);

  await pairing.loadReview(proof.requestId, new AbortController().signal);

  await pairing.approveReview('12345678');

  expect(pairing.reviewProof()).toEqual(proof);
  expect(pairing.reviewFailure()).toBeNull();
  expect(pairing.message()).toContain('Enter the code again');

  await pairing.approveReview('12345678');

  expect(verify).toHaveBeenCalledTimes(2);
  expect(pairing.reviewProof()).toBeNull();
});
