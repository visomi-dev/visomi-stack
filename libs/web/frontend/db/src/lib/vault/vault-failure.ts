import { VaultError, type CryptoContractError, type VaultState } from '@visomi-stack/shared-db';

export function vaultPasskeyError(error: unknown, signal: AbortSignal, operation: 'create' | 'get'): VaultError {
  if (signal.aborted) {
    return new VaultError('cancelled');
  }

  if (error instanceof VaultError) {
    return error;
  }

  switch (error instanceof DOMException || error instanceof Error ? error.name : undefined) {
    case 'AbortError':
    case 'NotAllowedError':
      return new VaultError('cancelled');
    case 'SecurityError':
      return new VaultError('origin-mismatch');
    case 'NotSupportedError':
      return new VaultError('unsupported-prf');
    case 'InvalidStateError':
      return new VaultError(operation === 'create' ? 'passkey-already-registered' : 'unavailable');
    default:
      return new VaultError('unavailable');
  }
}

export function vaultFailureState(code: VaultError['code'] | CryptoContractError['code']): VaultState {
  switch (code) {
    case 'quota':
    case 'quota-exceeded':
      return 'quota';
    case 'recovery-required':
    case 'unsupported-prf':
    case 'cancelled':
    case 'origin-mismatch':
      return code;
    default:
      return ['integrity-failure', 'context-mismatch', 'key-invalid', 'malformed', 'corrupt'].includes(code)
        ? 'corrupt'
        : 'unavailable';
  }
}
