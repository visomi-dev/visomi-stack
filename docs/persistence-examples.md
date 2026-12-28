# Vault and Cloud examples

Use synthetic notes and accounts in your demo workspaces.

| Example                        | Where data lives                                                                                                                                                                                       | Who can read it                                                                                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vault with synchronization** | A new test note starts in IndexedDB. An automatic backup stores its encrypted envelope in private S3-compatible storage. PostgreSQL stores opaque references, versions, integrity and access metadata. | A device with a usable key can read its local copy. Access to the workspace and signed device authorization are required to download the backup.                                          |
| **Cloud**                      | Notes go directly to PostgreSQL through the SaaS records API.                                                                                                                                          | The owner can create, read, edit, and delete notes. An explicitly permitted test account can read shared notes. Trusted services and database administrators can read the stored content. |

Stack offers two persistence modes. Use Cloud for service-readable data and account-based collaboration. Use Vault for client-encrypted data synchronized across approved devices. IndexedDB holds each device’s encrypted copy and pending changes within the synchronized Vault. Cloud access uses a verified account session, resource grants, and PostgreSQL row-level security (RLS). Cloud is service-readable SaaS storage and makes no zero-knowledge claim.

## Example routes and storage availability

Normal authentication registers the Example domain in development, test and production modes. In single mode, Vault is at `/app/{en,es}/vault` and Cloud is at `/app/{en,es}/db-example/cloud`. In split mode, Vault is at `/{en,es}/` on the vault origin and Cloud is at `/{en,es}/db-example/cloud` on the app origin. The gateway mounts the API at `/api/example/vault` and `/api/example/cloud`. The standalone API serves the same routers at `/example/vault` and `/example/cloud` from its root. Both require a current verified full session, even for the policy probes. The former API namespace `/persistence` and the flattened example slugs have no API aliases.

The technical hybrid harness is at `/app/{en,es}/vault/db-example` in single mode or `/{en,es}/db-example` on the split vault origin. It is used for route isolation, offline sync and pairing regression tests. It uses the new Vault API and requires `NODE_ENV=development` or `NODE_ENV=test`, `PERSISTENCE_EXAMPLE=true`, and `PERSISTENCE_DEMOS=true`. Its server-readable operations and ability to create inline test workspaces are gated to that profile. The regular Vault example creates object-backed resources only.

New backups require a private S3-compatible bucket with these server-only settings.

- `PRIVATE_S3_ENDPOINT` is the base HTTPS origin. Use `https://t3.storageapi.dev` for Railway's virtual-host buckets. The server signs requests to the exact `<bucket>.t3.storageapi.dev` origin with region `auto`. Other endpoints use path-style requests signed for `us-east-1`. Development and tests also accept HTTP on `127.0.0.1`.
- `PRIVATE_S3_BUCKET` identifies the private bucket.
- `PRIVATE_S3_ACCESS_KEY` and `PRIVATE_S3_SECRET_KEY` authorize the server to read and create backup objects and delete abandoned uploads under `vault-backups/`.

Missing or unsafe storage configuration prevents setting up a new backup workspace. An already enrolled device can still unlock its existing encrypted copy when the session and local custody allow it. Previous workspaces keep their PostgreSQL ciphertext history and access rules. The tests start a pinned disposable SeaweedFS container with synthetic credentials. The API integration uses path-style URLs. The authenticated browser fixture forwards Railway-style signed requests to that local server while preserving the signed host and object path.

The [Railway IaC definition](../.railway/railway.ts) declares the `private-files` bucket and references its credentials from the gateway. Vault uses the `vault-backups/` prefix within that bucket. PostgreSQL persists backup references and authorization metadata on its own volume.

Private user files must be encrypted before upload with keys bound to the user's authorized private scope. The bucket stores ciphertext, and each use of the bucket must authorize access to its own scope. Vault already follows this rule for its backups. The current Example API supports Vault envelopes.

The standard database migrations install Cloud RLS and restore it when the schema is rebuilt. Local development, API integration, authenticated Playwright, and deployment all use the same migration history. See the [deployment guide](deployment.md#host-and-authentication-configuration) for migration login privileges.

## Reopen an existing workspace

Open **Cloud example** from the authenticated menu. The workspace list shows workspaces you own or have permission to read. Choose a workspace to see its notes, or use its direct link. If access is revoked, the workspace is removed from the next list and its direct link is denied.

Open **Vault example** from the menu and choose the existing vault. The list uses the signed-in account to find accessible backup workspaces. The vault still needs a linked device and explicit unlock to open its encrypted note. Reloading keeps the note address and locks the vault. If you need to sign in again, the app returns to that address so you can unlock the same vault.

The list includes a Vault Example workspace once the server has committed the initial device registry. A vault with no saved note is ready to open. Canceling setup or interrupting its first device registration leaves a reservation accessible through **Continue vault setup**. The owner can retry the same workspace with the original local unlock method. Setup can resume after device custody was partially stored. A new browser without local custody can link through device approval or recover with the 12 words saved for that vault and the encrypted server copy. **Create another vault** reserves a separate resource and reuses any unfinished reservation.

## Try Cloud sharing

1. Sign in to one test account, open **Cloud example**, and create a workspace. Save an owner-only note and a shared note with synthetic content.
2. Open **Share workspace** as the owner. Choose **Share by email** to grant a verified test account read access and send its workspace address. Choose **Share by link** to create a seven-day link that a signed-in, verified account can redeem. Open the invitation in a separate browser profile.
3. Open the workspace with the reader. Only the shared note appears. Edit the shared note as the owner and verify that the reader sees the change without reloading. Try the same address in a third, unrelated profile to see access denied.
4. Open **People with access** as the owner and remove the reader. The reader’s screen automatically clears its notes, and the reader cannot use the link to rejoin. Disabling or replacing the link stops future joins through that link. Current readers keep their grants until removed.

Sharing links contain a random token in the URL fragment. PostgreSQL stores only its hash and expiration. Redeeming a link requires a verified session and grants read access through the same membership, grant, and RLS rules as email sharing. The email contains the workspace address and does not carry an access token. If delivery fails after the grant commits, Cloud reports that the account has access and lets the owner retry sending.

Open Cloud workspaces refresh through the Cloud API. Each read rechecks
membership and record permissions, including RLS. Socket.IO is available from
the single origin and from the vault origin in split mode.

The API derives the actor from the verified session and checks membership, resource grants, and record rules. The Cloud product uses its own resource scopes in the existing persistence tables. For record operations, the API switches its transaction to `visomi_cloud_example_records`, a non-owning, non-superuser role without `BYPASSRLS`, and sets the server-derived account and scope as transaction-local context. PostgreSQL checks active membership, the explicit reader grant, and each record’s owner/audience. Policies also constrain record writes and idempotency receipts. The transaction uses the same tenant lock as grant changes. Notes older than 90 days are hidden. When the owner creates a note, the same transaction clears expired content and reclaims its capacity under that restricted role. If the role is missing or RLS is inactive, CRUD fails closed. The standard pool still handles sessions and grant administration. RLS constrains the effective record role and complements the application’s authorization. The database and trusted runtime retain access to plaintext.

## Back up and restore a Vault note

1. On **Vault example**, select **Set up my vault**. Register or select a vault unlock passkey on the origin serving Vault, or choose a local six-digit PIN. Save the 12 generated words outside the browser, acknowledge that you saved them, and confirm the vault backup. Then type a synthetic note. Setup creates a private resource in the existing authorized `private-resources` scope.
2. After a short pause in typing or when the editor loses focus, the browser automatically encrypts the edit and starts its backup. Before upload, the encrypted note is stored in IndexedDB’s outbox. The opaque replica sends that same envelope in a signed request. The API selects the object key from the authorized resource and a fresh opaque ID, writes the immutable object and reads it back. It commits the reference and the history update only after the bytes match. The replica clears the outbox after it verifies the committed write.
3. Open the workspace address in a fresh profile signed in to the same test account. Choose **Link a device** and request pairing. In the first profile, choose **Review request** on the in-app notice or open the review link from the new profile. Unlock the first profile if needed. Enter the 8-digit code shown on the new profile and approve. The new profile verifies the approval and finishes using its local unlock method. If the attempt ends before the code is verified, choose **Start again** on the new profile.
4. Select **Open vault note** to return to the same Vault workspace. The first restore starts automatically when the paired workspace opens. The recipient verifies the encrypted history and stores the same encrypted note in IndexedDB before showing its content. After reloading, unlock the paired profile to read its local copy.

Vault Example uses an authenticated socket hint to refresh pending requests, pairing messages and approval status. Visible tabs recheck over HTTP when they resume and when a socket is disconnected. The review link identifies a scoped, five-minute request. The server verifies the recipient’s signed proof before listing the request and relays three public OPAQUE messages. The code stays in the browsers for one attempt. The approver verifies the recipient’s signed enrollment before wrapping the data key. The recipient verifies the approval and delivery against the signing key authenticated during the exchange. Manual pairing in the hybrid harness still uses pasted requests and fingerprints.

Setup uses a verified vault-host session to register a vault unlock passkey or
select a previously registered vault credential. The server verifies WebAuthn
with RP ID `vault-stack.visomi.dev` and stores the credential’s purpose and RP ID.
The browser uses PRF output locally for the wrappers. The server receives public
WebAuthn data with empty client extension results. Account sign-in passkeys belong
to `auth-stack.visomi.dev` and cannot be used to unlock the vault. A PRF-incapable
authenticator leaves the six-digit PIN option available. Canceling leaves setup
retryable.

See [Vault passkey options](architecture/adr/vault-passkey-options.md) for the vault gateway design.

The browser asks for the resource and device PRF outputs in one assertion. If the authenticator returns only the first output, setup obtains the second in a separate assertion before saving either wrapper. Both outputs stay in the browser and are consumed only by their original wrappers. Previously configured vaults use their stored credential or PIN, including dedicated vault credentials created by older versions. A synced passkey alone cannot restore the encrypted device identity or data-key wrapper held in the original profile. A new profile needs an authorized delivery. Pairing prefers a registered account credential and remembers the scoped request across reloads. A separate action creates a new credential. A local PIN is available even when the browser advertises PRF. The vault locks after five minutes without interaction, on page exit or navigation out of Vault, and when the account session ends. The account menu also offers immediate locking. [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension).

Object-backed requests check the current account and private scope. The existing signed `sync` action authorizes each pull against the current device roster and the verified session. The recipient still needs the approved device delivery to decrypt the note. The bucket stays private. The API reads the object server-side and checks its size, SHA-256 digest and envelope version before returning it. A prefix provides organization. Scope and device checks provide authorization. Plaintext, raw decryption keys, the PIN, and PRF output stay in the browser. The server uses the MIT-licensed S3 Lite Client’s public signing API and sends the short-lived signed request through native fetch. Credentials and signed URLs stay on the server. Fetch rejects redirects and aborts on a four-second deadline that also covers streamed reads.

The browser verifies every page through one pinned head before committing it to IndexedDB. It waits and retries the current request on a rate limit, keeping verified pages in memory until the final transaction. A missing, truncated or corrupt object aborts the restore and keeps existing local data and the pending encrypted outbox. Existing PostgreSQL retention and replay fences still apply. Losing all usable keys can permanently lose access to the backup workspace.

After the first verified restore, an unlocked object-backed workspace can receive live updates through the existing realtime gateway. The socket subscription uses a device proof tied to the current account session and the exact private resource. Each delivery rechecks access, pairing, generation and revocation. A committed upload sends only a cursor to that resource’s approved subscribers. Each browser independently checks and restores the opaque history through its authorized HTTP pull. A draft or pending upload defers incoming changes. After unlock or network reconnection the browser retries the existing signed outbox before pulling. The editor is read-only while a verified read or publication is in progress. Offline changes that have reached IndexedDB survive a reload. Unlocking or reconnecting checks for missed updates from the local pin. The header reflects the actual pull or upload, and offers a retry if it fails. Notifications are best effort. Progress and retry feedback use a compact header indicator and a polite status announcement that keeps focus in the editor. [W3C guidance on status messages](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html).

The API commits one staging reservation per workspace, then uploads and verifies the object outside the tenant transaction. A retry of the same signed operation uses the same object key while the reservation is live. Publication rechecks device and scope authority, the stream head and the reservation before atomically publishing the reference and clearing the reservation. After the reservation expires, the next upload or the owner’s Vault maintenance endpoint can delete its abandoned object outside the tenant transaction. Failed deletion leaves the reservation in place and blocks allocation of another staged object for that workspace. The [sync contract](architecture/contracts/persistence-keys-sync.md#transport-and-conflict-behavior) defines when an in-flight pull is denied after revocation. Use an unversioned demo bucket so object deletion releases the stored bytes. Bucket versioning and provider retention can retain copies independently of application cleanup. Maintenance only sees tracked reservations. Older untracked objects require an independently verified inventory before any cleanup. The disposable fixture clears its bucket at teardown.

The [authenticated browser test](../apps/web/app-e2e/auth/vault-object-backup.auth.spec.ts) compares the original outbox envelope with the upload, the stored object and restored IndexedDB bytes. It checks reference-only PostgreSQL rows, same-account and unrelated-account denial, retry after a truncated download, a live update in a second profile without navigation, draft protection, a missed update while locked, and the fixed-size sync indicator. It uses Chromium and a virtual authenticator for recipient PRF. The [Vault PIN setup tests](../apps/web/app-e2e/auth/vault-pin-setup.auth.spec.ts) cover explicit PIN setup and reopen in Chromium, Firefox and WebKit. The [Vault passkey setup tests](../apps/web/app-e2e/auth/vault-passkey-setup.auth.spec.ts) cover Chromium registration of a distinct vault credential, rejection of
cross-purpose credential use, and cancellation.

### Recovery and deletion in the Stack example

The browser generates a separate ECDSA P-256 and RSA-OAEP-3072 recovery identity and displays 12 generated words once. Save all 12 in order. Losing them loses this recovery option. The browser encrypts the identity with the words. PostgreSQL stores the encrypted copy in the same transaction as the signed recovery approval. At initial setup, that transaction includes the signed primary-device bootstrap. The words, PIN, PRF output, and clear keys stay on the device.

In a fresh signed-in browser, open the same vault and choose **Link a device** → **Recover with 12 words**. Confirm your identity when prompted. You return to the same recovery screen and enter the words there. The field accepts extra whitespace and any letter case. Select a local unlock method. The browser decrypts the recovery identity, verifies its signed membership and history, and signs enrollment for the new device. Local wrappers and recovery copies are origin-bound. Plan enrollment before changing origins.

An unlocked device can set up a backup for an existing vault. Open **Manage recovery words** and choose **Set up a vault backup** or **Save new recovery words**. Replacement commits the new encrypted copy before revoking the selected old identity and rotating the key. Only the vault owner can revoke the owner's devices or recovery identities. The owner's device revocation flow removes the existing recovery identities, so save new words afterward. Earlier TXT backups are unsupported. A vault with all devices lost and no active encrypted recovery copy cannot be recovered. [Device and sync contract](architecture/contracts/persistence-keys-sync.md), [checkpoint recovery](../apps/web/vault/src/app/db/example-vault-recovery.ts).

The owner can delete the selected vault from **Your vaults**, even without a vault unlock method. Starting deletion requires a recent account passkey sign-in or a recent password or Google sign-in with a second factor. If prompted, confirm your identity, then select and confirm the vault again in **Your vaults**. Once deletion starts, the server blocks new scope operations. With a verified session, the owner can confirm the pending deletion again even after the recent sign-in expires. The server retries removal of encrypted backup revisions before dropping the registry. Other scopes remain independent. Encrypted data already stored on other devices can survive deletion.

### Configured vault reload and unlock

Single mode uses the shared session for SSR and sends signed-out users to
`/app/{en,es}/auth/sign-in`. In split mode, a protected document without a
valid vault cookie starts a handoff. An existing auth session can complete
it without entering credentials. Both modes return to an allowlisted vault route.

A local binding that needs unlocking opens `/app/{en,es}/vault/unlock` in
single mode or `/{en,es}/unlock` on the split vault origin with validated
workspace identifiers. Canceling stays on that page. Explicit
unlock returns to the same canonical note URL. A loaded vault can still unlock
its local ciphertext when offline and hold encrypted changes for sync. The stack
does not install a service worker for offline navigation or reload.

See the [configured reload tests](../apps/web/app-e2e/auth/configured-vault-reload.auth.spec.ts)
and the [web origin architecture](architecture.md#public-and-vault-origins).
