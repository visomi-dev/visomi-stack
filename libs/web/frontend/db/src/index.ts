export * from './lib/crypto/cipher';
export { webCryptoDigest } from './lib/crypto/digest';
export { BrowserVault } from './lib/vault/browser-vault';
export { PrfUnlock } from './lib/vault/prf';
export { membershipCrypto, WebCryptoDevices, type DeviceIdentity } from './lib/crypto/devices';
export { provisionDeviceIdentity, restoreDeviceIdentity } from './lib/vault/identity-custody';
export {
  SyncReplica,
  replicaId,
  type ReplicaPin,
  type ReplicaStorage,
  type ReplicaTransport,
} from './lib/sync/replica';
export { exportEncryptedBackup, restoreEncryptedBackup } from './lib/vault/backup';
export { UserHeldRecovery } from './lib/vault/recovery';
export { createPrfCredential } from './lib/vault/prf-credential';
export { DeviceCustody, deviceCustodyContext } from './lib/vault/device-custody';
export { PinUnlock, createPinMethodId, isVaultPin, pinMethod } from './lib/vault/pin';
export { vaultFailureState, vaultPasskeyError } from './lib/vault/vault-failure';
export { readRecoveryCopy, writeRecoveryCopy } from './lib/vault/recovery-copy';
export { checkRecoveryWords } from './lib/vault/recovery-phrase';
