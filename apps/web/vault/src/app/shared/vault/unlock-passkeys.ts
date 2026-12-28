import {
  bufferToBase64URLString,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { VaultError } from '@visomi-stack/shared-db';
import { vaultPasskeyError } from '@visomi-stack/web-frontend-db';

import { isMountedVaultPath, vaultPageHeader } from '@visomi-stack/web-shared-observability';
import type { AuthHttp } from '@visomi-stack/web-angular/app/auth/shared/http';

const endpoint = '/api/auth/passkeys/vault';

export function listVaultPasskeyIds(http: AuthHttp, signal: AbortSignal): Promise<{ credentialIds: string[] }> {
  return http.request('GET', '/passkeys/vault-credentials', undefined, signal);
}

export async function ensureVaultPasskeys(
  view: Window,
  auth: AuthHttp,
  signal: AbortSignal,
  known?: readonly string[],
) {
  if (known?.length) {
    return known;
  }

  const { credentialIds } = await listVaultPasskeyIds(auth, signal);

  if (credentialIds.length) {
    return credentialIds;
  }

  const enrolled = await enrollVaultPasskey(view, signal);

  return [enrolled];
}

export async function enrollVaultPasskey(view: Window, signal: AbortSignal): Promise<string> {
  const request = await vaultCeremony(view, signal);
  const { challengeId, options } = await request<{
    challengeId: string;
    options: PublicKeyCredentialCreationOptionsJSON;
  }>('/registration/options', {});

  if (options.rp.id !== view.location.hostname) {
    throw new VaultError('origin-mismatch');
  }

  signal.throwIfAborted();

  const response = await startRegistration({ optionsJSON: options }).catch((error: unknown) => {
    throw vaultPasskeyError(error, signal, 'create');
  });

  signal.throwIfAborted();

  if (response.clientExtensionResults.prf?.enabled !== true) {
    throw new VaultError('unsupported-prf');
  }

  // Authenticator extension results are key material and stay on this device.
  await request('/registration/verify', { challengeId, response: { ...response, clientExtensionResults: {} } });

  return response.id;
}

export function verifyVaultPasskey(view: Window) {
  return async (signal: AbortSignal) => {
    if (!view.navigator.onLine) {
      return undefined;
    }

    let ceremony: { challengeId: string; options: PublicKeyCredentialRequestOptionsJSON };
    let request: Awaited<ReturnType<typeof vaultCeremony>>;

    try {
      const send = await vaultCeremony(view, signal);
      const options = await send<typeof ceremony>('/authentication/options', {});

      request = send;
      ceremony = options;
    } catch (error) {
      // Existing local custody can still open after the connection is lost.
      if (error instanceof TypeError && !signal.aborted) {
        return undefined;
      }

      throw error;
    }

    const { options, challengeId } = ceremony;

    if (options.rpId !== view.location.hostname) {
      throw new VaultError('origin-mismatch');
    }

    return {
      challenge: options.challenge,
      credentialIds: options.allowCredentials?.map(({ id }) => id) ?? [],
      verify: async (key: PublicKeyCredential) => {
        const assertion = key.response as AuthenticatorAssertionResponse;

        await request('/authentication/verify', {
          challengeId,
          response: {
            id: key.id,
            rawId: bufferToBase64URLString(key.rawId),
            type: key.type,
            clientExtensionResults: {},
            response: {
              clientDataJSON: bufferToBase64URLString(assertion.clientDataJSON),
              authenticatorData: bufferToBase64URLString(assertion.authenticatorData),
              signature: bufferToBase64URLString(assertion.signature),
              ...(assertion.userHandle && { userHandle: bufferToBase64URLString(assertion.userHandle) }),
            },
          },
        });
      },
    };
  };
}

async function vaultCeremony(view: Window, signal: AbortSignal) {
  const session = await view.fetch('/api/auth/session', {
    signal,
    cache: 'no-store',
    headers: isMountedVaultPath(view.location.pathname) ? { [vaultPageHeader]: '1' } : undefined,
  });

  if (!session.ok) {
    throw new VaultError('unavailable');
  }

  const { csrfToken }: { csrfToken: string } = await session.json();

  return async <T>(path: string, body: object): Promise<T> => {
    const response = await view.fetch(endpoint + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      throw new VaultError(response.status === 400 ? 'passkey-not-registered' : 'unavailable');
    }

    return (response.status === 200 ? response.json() : undefined) as Promise<T>;
  };
}
