import {
  type KeyDomain,
  deviceProofSchema,
  deviceProofMessage,
  keyDomainId,
  VaultError,
  protocolIdSchema,
  signingPinSchema,
  wrappingContextSchema,
  type WrappingContext,
  type DeviceProof,
} from '@visomi-stack/shared-db';
import {
  WebCryptoCipher,
  WebCryptoDevices,
  type PreparedKeyWrap,
  type PrfUnlock,
  createPinMethodId,
  deviceCustodyContext,
} from '@visomi-stack/web-frontend-db';
import { HttpErrorResponse } from '@angular/common/http';
import type { Location } from '@angular/common';
import { signal } from '@angular/core';
import type { Router } from '@angular/router';
import { z } from 'zod';

import type { VaultCeremony } from '../observability/vault-activity';
import { browserPrfUnlock } from '../shared/vault/local-unlock';
import { enrollVaultPasskey, ensureVaultPasskeys } from '../shared/vault/unlock-passkeys';
import type { VaultSession } from '../shared/vault/vault-session';

import type { ExamplePairingEnrollment } from './example-pairing-enrollment';
import type { ExamplePairingPasskey } from './example-pairing-passkey';
import type { ExampleRoster } from './example-membership';
import { requestPairingProof, refreshPairingProof } from './example-pairing-proof';
import { readRecoveryWords, requireRecoveryGeneration } from './example-vault-recovery';
import { registeredVaultMethod } from './example-vault-enrollment';
import { exampleLocalKey, examplePrivatePath, vaultReviewParams, type ExampleTarget } from './example-contracts';

import type { DatabaseHttp } from '@visomi-stack/web-angular/app/shared/db/http';
import type { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';

const verifiedPairingSchema = z.strictObject({
  requestId: protocolIdSchema,
  signer: signingPinSchema,
  verified: z.literal(true),
});

type VerifiedPairing = z.infer<typeof verifiedPairingSchema>;

export class ExamplePairingDraft {
  private preparedRequest?: { ownerId: string; roster: ExampleRoster; credentialIds?: readonly string[] };

  readonly dedicated = signal(false);

  constructor(
    private readonly target: ExampleTarget,
    private readonly view: Window,
    private readonly navigation: { router: Router; location: Location; reviewPath?: string },
    private readonly api: DatabaseHttp,
  ) {}

  prepare(ownerId: string, roster: ExampleRoster, credentialIds?: readonly string[]): void {
    this.preparedRequest = { ownerId, roster, credentialIds };
  }

  async openRequest(options: {
    auth: AuthHttp;
    enrollment: ExamplePairingEnrollment;
    passkey: ExamplePairingPasskey;
    vault: VaultSession;
    rpId: string;
    backed: boolean;
    ownerId: string;
    usePin: boolean;
    createNew: boolean;
    supplied?: Uint8Array;
    recovery: string;
    signal: AbortSignal;
    preparing: () => void;
    ceremony?: VaultCeremony;
  }) {
    const { enrollment, passkey, ownerId, backed, usePin, recovery, signal: abortSignal } = options;
    const cached = this.preparedForRequest(options);
    const opening = recovery
      ? readRecoveryWords(
          this.api,
          examplePrivatePath(this.target),
          { key: exampleLocalKey(this.target), ownerId, origin: this.view.location.origin },
          recovery,
          abortSignal,
        )
      : undefined;

    options.recovery = '';

    const authority = await opening;
    const registry = await (cached?.roster ?? this.freshRoster(enrollment, ownerId, abortSignal));

    if (authority) {
      requireRecoveryGeneration(authority, registry);
    }

    const draft = backed ? this.readDraft(ownerId, registry.key) : undefined;
    const gesture = backed && !usePin ? passkey.gesture('continue', false, options.ceremony) : undefined;
    const credentials = pairingCredentials(options.ceremony, this.view, Boolean(cached));
    const { context, custody, prepared } = await openPairingDevice({
      ...options,
      view: this.view,
      drafts: this,
      key: registry.key,
      draft,
      prf:
        gesture &&
        browserPrfUnlock(this.view, options.rpId, {
          cancellation: abortSignal,
          beforeAssertion: gesture,
          ...(credentials && { credentials }),
        }),
      beforeCreate: gesture,
      credentials,
      credentialIds: cached?.credentialIds,
      confirmBinding:
        cached &&
        (async () => {
          const current = await enrollment.roster(ownerId, abortSignal);
          const existing = await enrollment.registeredBinding(current);

          if (existing || keyDomainId(ownerId, current.key) !== keyDomainId(ownerId, registry.key)) {
            throw new VaultError('revision-conflict');
          }
        }),
    });

    try {
      options.preparing();
      const enrolled = registry.devices.some(
        (device) => device.id === context.deviceId && device.ownerId === ownerId && !device.revokedAt,
      );
      const proof = await this.proofFor(context, custody, {
        draft,
        registry,
        abortSignal,
        backed,
        enrolled,
        recovering: Boolean(authority),
      });

      prepared?.expireAt(Date.parse(proof.expiresAt));

      const fingerprint = await new WebCryptoDevices(this.view.crypto).fingerprint(proof);

      return { context, custody, proof, fingerprint, prepared, authority, registry, enrolled };
    } catch (error) {
      prepared?.discard();

      throw error;
    }
  }

  draftKey(owner: string) {
    return `visomi.vault-pairing.v1:${owner}:${this.target.tenantId}:${this.target.scopeId}`;
  }

  readDraft(ownerId: string, key: WrappingContext['key']) {
    const raw = this.view.localStorage.getItem(this.draftKey(ownerId));

    if (!raw) {
      return;
    }

    let value: unknown;

    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    const draft = z
      .strictObject({
        context: wrappingContextSchema,
        proof: deviceProofSchema.optional(),
        dedicated: z.literal(true).optional(),
        published: z.boolean().optional(),
        recovering: z.boolean().optional(),
        verifiedPairing: verifiedPairingSchema.optional(),
      })
      .safeParse(value);

    if (!draft.success) {
      return;
    }

    const { context, proof, verifiedPairing } = draft.data;

    if (
      context.ownerId !== ownerId ||
      context.origin !== this.view.location.origin ||
      context.key.generation > key.generation ||
      keyDomainId(ownerId, context.key) !== keyDomainId(ownerId, { ...key, generation: context.key.generation }) ||
      (verifiedPairing && verifiedPairing.requestId !== proof?.requestId)
    ) {
      return;
    }

    const proofDoesNotMatchContext =
      proof &&
      (proof.deviceId !== context.deviceId ||
        proof.ownerId !== ownerId ||
        keyDomainId(ownerId, proof.key) !== keyDomainId(ownerId, context.key));

    if (proofDoesNotMatchContext) {
      return;
    }

    return draft.data;
  }

  save(
    context: WrappingContext,
    state: {
      proof?: DeviceProof;
      published?: boolean;
      recovering?: boolean;
      dedicated?: boolean;
      verifiedPairing?: VerifiedPairing;
    } = {},
  ) {
    const previous = this.readDraft(context.ownerId, context.key);
    const retained = previous?.context.deviceId === context.deviceId && previous.dedicated === true;
    const dedicated = state.dedicated === true || retained;

    this.dedicated.set(dedicated);

    this.view.localStorage.setItem(
      this.draftKey(context.ownerId),
      JSON.stringify({ ...state, context, dedicated: dedicated ? true : undefined }),
    );
  }

  retired(error: unknown) {
    return (
      error instanceof HttpErrorResponse && error.status === 404 && error.error?.error === 'device_challenge_invalid'
    );
  }

  async resume(ownerId: string, key: KeyDomain, abortSignal: AbortSignal) {
    const draft = this.readDraft(ownerId, key);

    this.dedicated.set(draft?.dedicated === true);

    if (draft?.proof && !draft.recovering) {
      const fingerprint = await new WebCryptoDevices(this.view.crypto).fingerprint(draft.proof);

      abortSignal.throwIfAborted();

      return {
        context: draft.context,
        proof: draft.proof,
        fingerprint,
        token: JSON.stringify(draft.proof),
        reviewLink: this.reviewLink(draft.proof),
        authenticatedSigner: draft.verifiedPairing?.signer,
      };
    }

    return null;
  }

  reviewLink(proof: DeviceProof) {
    const { router, location, reviewPath = '/security' } = this.navigation;
    const link = router.createUrlTree([reviewPath], {
      queryParams: vaultReviewParams({ ...this.target, requestId: proof.requestId }),
    });

    return new URL(location.prepareExternalUrl(router.serializeUrl(link)), this.view.location.origin).href;
  }

  async publish(context: WrappingContext, proof: DeviceProof, abortSignal: AbortSignal) {
    const published = await this.api
      .vault(`${examplePrivatePath(this.target)}/devices/pairing`, proof, abortSignal)
      .catch((error: unknown) => {
        if (this.retired(error)) {
          this.save(context);
        }

        throw error;
      });
    const confirmed = deviceProofSchema.parse(published);

    if (deviceProofMessage(confirmed) !== deviceProofMessage(proof) || confirmed.proof !== proof.proof) {
      throw new VaultError('corrupt');
    }

    this.save(context, { proof, published: true });
  }

  private preparedForRequest({
    ownerId,
    recovery,
    usePin,
    createNew,
  }: {
    ownerId: string;
    recovery: string;
    usePin: boolean;
    createNew: boolean;
  }) {
    const prepared = this.preparedRequest;

    this.preparedRequest = undefined;

    return !recovery && !usePin && !createNew && prepared?.ownerId === ownerId ? prepared : undefined;
  }

  private async freshRoster(enrollment: ExamplePairingEnrollment, ownerId: string, abortSignal: AbortSignal) {
    const roster = await enrollment.roster(ownerId, abortSignal);
    const existing = await enrollment.registeredBinding(roster);

    if (existing) {
      throw new VaultError('revision-conflict');
    }

    return roster;
  }

  private async proofFor(
    context: WrappingContext,
    custody: Awaited<ReturnType<VaultSession['device']>>,
    options: {
      draft: ReturnType<ExamplePairingDraft['readDraft']>;
      registry: ExampleRoster;
      abortSignal: AbortSignal;
      backed: boolean;
      enrolled: boolean;
      recovering: boolean;
    },
  ) {
    const { draft, registry, abortSignal, backed, enrolled, recovering } = options;
    const proof = draft?.context.deviceId === context.deviceId ? draft.proof : undefined;

    if (proof && !refreshPairingProof(proof, backed, recovering, enrolled)) {
      return proof;
    }

    const keys = await custody.publicKeys();

    return requestPairingProof(this.api, examplePrivatePath(this.target), custody, {
      ownerId: context.ownerId,
      deviceId: context.deviceId,
      keys,
      key: registry.key,
      backed,
      abortSignal,
    });
  }
}

function pairingCredentials(ceremony: VaultCeremony | undefined, view: Window, prepared: boolean) {
  return ceremony?.credentials(view, prepared ? 'warm' : 'cold');
}

type PairingDeviceOptions = {
  auth: AuthHttp;
  view: Window;
  rpId: string;
  vault: VaultSession;
  drafts: ExamplePairingDraft;
  backed: boolean;
  ownerId: string;
  key: KeyDomain;
  draft: ReturnType<ExamplePairingDraft['readDraft']>;
  usePin: boolean;
  createNew: boolean;
  supplied?: Uint8Array;
  signal: AbortSignal;
  prf?: PrfUnlock;
  credentials?: CredentialsContainer;
  credentialIds?: readonly string[];
  beforeCreate?: (signal: AbortSignal) => void | Promise<void>;
  confirmBinding?: () => Promise<void>;
};

async function selectPairingBinding(options: PairingDeviceOptions, base: Omit<WrappingContext, 'methodId'>) {
  const { draft, usePin, createNew, backed, view, rpId, auth, signal: abortSignal } = options;

  if (draft?.context.method === base.method && (!createNew || draft.dedicated)) {
    return { context: draft.context };
  }

  if (usePin) {
    return { context: { ...base, methodId: createPinMethodId(view.crypto) } };
  }

  if (backed && !createNew) {
    let prepared: PreparedKeyWrap | undefined;

    try {
      const credentialIds = await ensureVaultPasskeys(view, auth, abortSignal, options.credentialIds);
      const prf =
        options.prf ?? browserPrfUnlock(view, rpId, options.credentials && { credentials: options.credentials });
      const selected = await registeredVaultMethod(prf, base, auth, abortSignal, {
        credentialIds,
        consumeResource: async (binding, secret) => {
          const wrap = await new WebCryptoCipher(view.crypto).prepareWrap(secret, binding, abortSignal);

          prepared = wrap;
        },
      });

      return { context: selected.binding, unlock: selected.unlock, prepared };
    } catch (error) {
      prepared?.discard();

      throw error;
    }
  }

  const gesture = options.beforeCreate?.(abortSignal);

  if (gesture) {
    await gesture;
  }

  const methodId = await enrollVaultPasskey(view, abortSignal);

  return { context: { ...base, methodId } };
}

export async function openPairingDevice(options: PairingDeviceOptions) {
  const {
    view,
    rpId,
    vault,
    drafts,
    backed,
    ownerId,
    key,
    draft,
    usePin,
    createNew,
    supplied,
    signal: abortSignal,
  } = options;
  const { context, unlock, prepared } = await selectPairingBinding(options, {
    key,
    ownerId,
    deviceId: view.crypto.randomUUID(),
    method: usePin ? 'pin-argon2id' : 'passkey-prf',
    origin: view.location.origin,
  });

  try {
    await options.confirmBinding?.();

    abortSignal.throwIfAborted();

    if (backed && context.deviceId !== draft?.context.deviceId) {
      drafts.save(context, { dedicated: createNew });
    }

    const previous = await vault.localBinding(deviceCustodyContext(context).key);
    const prf =
      options.prf ??
      (!usePin && options.credentials ? browserPrfUnlock(view, rpId, { credentials: options.credentials }) : undefined);
    const custody = await vault.device(context, rpId, previous ? 'resume' : true, supplied, unlock ?? prf);

    abortSignal.throwIfAborted();

    return { context, custody, prepared };
  } catch (error) {
    prepared?.discard();

    throw error;
  } finally {
    unlock?.cancel();
  }
}
