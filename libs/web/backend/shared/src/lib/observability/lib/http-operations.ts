import type { TelemetryFeature } from '@visomi-stack/web-shared-observability';

type FeatureOperation = `${TelemetryFeature}.${string}`;

/** Reviewed operation names keyed by static OpenAPI operation ID. */
export const httpOperations = {
  notifications_readPush: 'vault.push.read',
  notifications_registerPush: 'vault.push.register',
  notifications_removePush: 'vault.push.remove',
  notifications_testPush: 'vault.push.test',
  api_home: 'api.home',
  api_openapi: 'api.openapi',
  observability_snapshot: 'observability.snapshot',
  observability_example: 'observability.example',
  password_signUp: 'auth.password.signup',
  password_signIn: 'auth.password.signin',
  password_verifySignIn: 'auth.password.verify',
  password_startReauthentication: 'auth.password.reauth.start',
  password_completeReauthentication: 'auth.password.reauth.complete',
  password_addPassword: 'auth.password.add',
  password_changePassword: 'auth.password.change',
  password_removePassword: 'auth.password.remove',
  email_requestVerification: 'auth.email.request',
  email_verifyEmail: 'auth.email.verify',
  email_requestEmailChange: 'auth.email.change.request',
  email_verifyEmailChange: 'auth.email.change.verify',
  email_resendChallenge: 'auth.challenge.resend',
  google_startGoogle: 'auth.google.start',
  google_completeGoogle: 'auth.google.complete',
  google_verifyGoogleEmail: 'auth.google.verify',
  google_unlinkGoogle: 'auth.google.unlink',
  totp_setupTotp: 'auth.totp.setup',
  totp_confirmTotp: 'auth.totp.confirm',
  totp_removeTotp: 'auth.totp.remove',
  totp_regenerateRecoveryCodes: 'auth.totp.regenerate',
  recovery_requestRecovery: 'auth.recovery.request',
  recovery_verifyRecovery: 'auth.recovery.verify',
  recovery_requestReset: 'auth.password.reset.request',
  recovery_completeReset: 'auth.password.reset.complete',
  recovery_stagePassword: 'auth.recovery.password',
  recovery_completePassword: 'auth.recovery.complete',
  devices_requestApproval: 'auth.devices.request',
  devices_getApprovalStatus: 'auth.devices.status',
  devices_reviewApproval: 'auth.devices.review',
  devices_approve: 'auth.devices.approve',
  devices_deny: 'auth.devices.deny',
  devices_cancelApproval: 'auth.devices.cancel',
  devices_consumeApproval: 'auth.devices.consume',
  methods_getProviders: 'auth.providers.read',
  methods_getMethods: 'auth.methods.read',
  native_validate: 'auth.native.validate',
  native_authorize: 'auth.native.authorize',
  native_exchange: 'auth.native.exchange',
  sessions_getSession: 'auth.session.read',
  sessions_logout: 'auth.session.logout',
  sessions_listSessions: 'auth.sessions.list',
  sessions_closeSession: 'auth.sessions.close',
  sessions_revokeOtherSessions: 'auth.sessions.revoke',
  passkeys_registrationOptions: 'auth.passkey.registration.options',
  passkeys_registerPasskey: 'auth.passkey.registration.verify',
  passkeys_authenticationOptions: 'auth.passkey.options',
  passkeys_authenticatePasskey: 'auth.passkey.verify',
  passkeys_listPasskeys: 'auth.passkeys.list',
  passkeys_vaultCredentialIds: 'auth.passkeys.vault',
  passkeys_vaultRegistrationOptions: 'vault.passkey.registration.options',
  passkeys_registerVaultPasskey: 'vault.passkey.registration.verify',
  passkeys_vaultAuthenticationOptions: 'vault.passkey.options',
  passkeys_verifyVaultPasskey: 'vault.passkey.verify',
  passkeys_renamePasskey: 'auth.passkeys.rename',
  passkeys_revokePasskey: 'auth.passkeys.revoke',
  vault_pairing_requests: 'vault.pairing.list',
  vault_pairing_publish: 'vault.pairing.publish',
  vault_pairing_read: 'vault.pairing.read',
  vault_pairing_cancel: 'vault.pairing.cancel',
  vault_pairing_code_read: 'vault.pairing.relay.read',
  vault_pairing_code_write: 'vault.pairing.relay.write',
  vault_device_request: 'vault.devices.request',
  vault_device_bootstrap: 'vault.devices.bootstrap',
  vault_recovery_copies: 'vault.recovery.copies',
  vault_recovery_authentication: 'vault.recovery.authenticate',
  vault_device_replace_recovery: 'vault.devices.replace_recovery',
  vault_device_approve: 'vault.devices.approve',
  vault_devices: 'vault.devices.list',
  vault_device_delivery: 'vault.devices.delivery',
  vault_device_revoke: 'vault.devices.revoke',
  vault_device_rotate: 'vault.devices.rotate',
  vault_sync_pull: 'vault.sync.pull',
  vault_sync_checkpoint: 'vault.sync.checkpoint',
  vault_sync_push: 'vault.sync.push',
  persistence_example_workspaces: 'vault.workspaces.list',
  example_vault_start_setup: 'vault.workspaces.setup',
  example_vault_delete: 'vault.workspaces.delete',
  persistence_maintenance: 'vault.maintenance',
  persistence_policy: 'vault.policy.read',
  persistence_create_tenant: 'vault.tenant.create',
  persistence_create_scope: 'vault.scope.create',
  persistence_member: 'vault.member.change',
  persistence_grant: 'vault.grant.change',
  persistence_records: 'vault.records.list',
  persistence_export: 'vault.records.export',
  persistence_record: 'vault.records.read',
  persistence_mutation: 'vault.records.mutate',
  cloud_example_persistence_example_workspaces: 'cloud.workspaces.list',
  cloud_example_persistence_maintenance: 'cloud.maintenance',
  cloud_example_persistence_policy: 'cloud.policy.read',
  cloud_example_persistence_create_tenant: 'cloud.tenant.create',
  cloud_example_persistence_create_scope: 'cloud.scope.create',
  cloud_example_persistence_member: 'cloud.member.change',
  cloud_example_persistence_grant: 'cloud.grant.change',
  cloud_example_persistence_records: 'cloud.records.list',
  cloud_example_persistence_export: 'cloud.records.export',
  cloud_example_persistence_record: 'cloud.records.read',
  cloud_example_persistence_mutation: 'cloud.records.mutate',
  cloud_list_readers: 'cloud.readers.list',
  cloud_create_share_link: 'cloud.share.link.create',
  cloud_disable_share_link: 'cloud.share.link.disable',
  cloud_redeem_share_link: 'cloud.share.link.redeem',
  cloud_share_with_email: 'cloud.share.email',
  cloud_remove_reader: 'cloud.readers.remove',
} as const satisfies Record<string, FeatureOperation>;

const otherOperations = [
  'api.unmatched',
  'app.render',
  'blog.index',
  'blog.article',
  'blog.feed',
  'site.page',
  'site.asset',
  'site.unmatched',
  'observability.browser.intake',
  'observability.visits',
  'realtime.health',
  'realtime.handshake',
  'realtime.devices.subscribe',
  'realtime.devices.notify',
  'realtime.session.subscribe',
  'realtime.session.check',
  'realtime.session.notify',
  'realtime.cloud.notify',
  'realtime.vault.pairing.notify',
  'realtime.vault.subscribe',
  'realtime.vault.notify',
] as const satisfies readonly FeatureOperation[];

export type HttpOperation = (typeof httpOperations)[keyof typeof httpOperations] | (typeof otherOperations)[number];
const approved = new Set<string>([...Object.values(httpOperations), ...otherOperations]);
const publicPageOperations: ReadonlySet<string> = new Set<HttpOperation>([
  'app.render',
  'blog.article',
  'blog.feed',
  'blog.index',
  'site.page',
]);

export function isPublicPageOperation(operation: string): boolean {
  return publicPageOperations.has(operation);
}

export type JobOperation = 'mail.deliver';

export function featureForOperation(operation: unknown): TelemetryFeature | undefined {
  if (operation === 'mail.deliver') {
    return 'mail';
  }

  if (isHttpOperation(operation)) {
    // The registry checks every operation prefix against FeatureOperation.
    return operation.split('.', 1)[0] as TelemetryFeature;
  }

  return undefined;
}

export function isHttpOperation(value: unknown): value is HttpOperation {
  return typeof value === 'string' && approved.has(value);
}

export function httpOperationFor(contract: string): HttpOperation | undefined {
  if (Object.hasOwn(httpOperations, contract)) {
    return httpOperations[contract as keyof typeof httpOperations];
  }

  return undefined;
}
