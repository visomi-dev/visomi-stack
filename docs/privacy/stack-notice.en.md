> **Unpublished draft. This is not legal advice. Review before use.**

# Stack privacy notice

This notice covers the Stack public site, sign-in, app dashboard, Cloud Example and Vault Example. It describes how these features handle data. The hosting details below describe the repository configuration.

- [UNCONFIRMED: Legal name and contact details of the organization responsible for your data.]
- [UNCONFIRMED: Applicable jurisdiction, legal bases for using data, your applicable privacy rights and how to exercise them.]
- [UNCONFIRMED: Minimum age to use Stack and any rules for children.]
- [UNCONFIRMED: Effective date.]

## 1. Your account and sign-in

- **Email and password.** We keep your account ID, email address in lowercase, when it was verified, when the account was created and its role and security status. We use this information to sign you in, secure your account and control access. If you set a password, we store a salted hash for checking it. We do not store the password itself.
- **Passkeys.** We store the credential ID and public key, its purpose (sign-in or Vault unlock), label, supported connection methods, authenticator model information when available, backup flags, a use counter and dates for setup, use and revocation. Your passkey's private key stays with your authenticator or passkey provider. Stack does not receive your fingerprint or face scan. Removing a passkey disables it in Stack and keeps its registration marked as revoked.
- **Authenticator app and account recovery codes.** If the authenticator app option is enabled, we store its shared secret encrypted so the server can check your codes. We record the enrollment status and last accepted code interval to prevent reuse. Codes change every 30 seconds. The server checks the current interval and the one on either side. Setup expires after 10 minutes. The 10 backup codes are stored as hashes. Each works once and has no time limit in the code. Used codes stay marked as used until the set is replaced or removed. Removing the authenticator disables the enrollment and deletes those backup codes. The disabled enrollment record, including the encrypted secret, remains. [UNCONFIRMED: Whether authenticator app setup is enabled in production.]
- **Google sign-in.** If enabled, Stack checks the identity token Google supplies. We keep the Google account identifier and issuer with the Stack account. Sign-in records can also keep the email Google supplied. Stack may ask you to verify that email separately. We do not store the original Google token or request access to other Google services through this flow. Disconnecting Google marks the link as revoked and leaves the record.
- **Sessions and one-time codes.** The server keeps a session ID, account and sign-in details, a security token for requests and session dates. Sessions expire no later than 30 days after creation. Signing out or revoking a session clears its sign-in details and leaves a blocked record. A session can expire with its details still stored. Email codes and account device-approval codes are valid for up to 10 minutes. Passkey challenges last up to three minutes. We store hashes of these codes or challenges and related information such as purpose, dates, attempts and, where needed, email or account ID. Passkey challenges are deleted when successfully claimed for checking or replaced in the same session. There is no automatic sweep of ordinary expired sessions, challenges, sign-in and recovery requests, pending authenticator setups or device approvals. Expiry stops their use. The one-time code that carries a sign-in to the dashboard or Vault lasts 60 seconds. Its server record is deleted on exchange, or pruned after expiry the next time a transfer code is issued.
- **Abuse prevention.** To limit repeated attempts, we keep counts and expiry times. The keys used for these counts can be derived from your IP address or account details with a server secret. Expired counts reset the next time the same key is used. There is no automatic sweep of these records.
- **Account controls.** You can manage sign-in methods and close sessions. Stack currently has no self-service account deletion or account-wide data export. [UNCONFIRMED: How to submit a privacy rights request and how account information is handled outside these controls.]

## 2. Cookies and browser storage

- Sign-in, the dashboard and Vault use separate signed session cookies. Each belongs to its own site address, is sent over HTTPS and is hidden from page scripts. The cookies are set with a 30-day lifetime. The server can reject the session sooner. A separate cookie helps transfer a sign-in between these addresses. It lasts up to 60 seconds and is cleared when used for the exchange. These cookies support account access.
- Your language follows the page address, such as `/en/` or `/es/`. There is no Stack language cookie or saved language setting. Stack saves your light, dark or system theme and your automatic sharing choice, where offered, in local storage for the relevant site address. These choices have no set expiry. They can remain until changed or the browser clears them.
- Tab storage can hold a Cloud invitation token while you sign in. Stack clears it when you claim the invitation successfully. With browser reporting on, tab storage can also remember that you were signed in, to report an unexpected return to sign-in. Stack clears that marker when appropriate, including when sharing is turned off or you sign out. Vault can use tab storage for the status of a pending recovery setup and local storage for device-linking details such as IDs and proof of the linking request. These details have no separate browser storage timer. Tab storage normally lasts until the tab is closed. Vault's longer-lived storage is described below.

## 3. Email and the delivery queue

Stack sends account codes for verification, sign-in, changes and recovery. It also sends security notices about actions such as email and password changes, changes to your authenticator, disconnecting Google and account recovery. If your mail app loads images, these messages can request the Stack logo from the sign-in site.

The repository configures a Redis queue for account email. The queue holds the recipient address, message type, the Stack address for mail assets, a random job ID and diagnostic IDs when available. For a code email it also holds the code itself and its expiry. The worker can try delivery up to five times and skips expired codes. Successful jobs are removed. For failed jobs, the queue is set to keep up to 100 records with a 10-minute age limit applied when jobs finish. This is not a guaranteed deletion time. The worker tries to clear message data and diagnostic IDs on handled final failures. A crash or failed cleanup can leave data behind. Waiting jobs have no fixed cleanup time.

Cloud's email-sharing option requires a direct mail connection on the web server. If available, it sends a workspace address to an existing verified Stack account without sending note content or an access token. The checked-in queue setup does not provide that connection, so the option is unavailable under that setup. Sharing by link works separately. [UNCONFIRMED: Production mail setup, provider identity, provider logs and retention.]

## 4. Cloud Example

The server can read the titles and text of your Cloud notes to store them, show them and search titles. It also keeps account and workspace references, access permissions, note IDs, dates and revisions. Notes can be private to the owner or visible to approved readers. The workspace owner can see readers' account emails and revoke their access.

A sharing link is valid for seven days. Stack stores a hash of the link token and its expiry. The record can remain after the link expires. Someone with the link can claim reader access using a verified Stack account, subject to access checks. The owner can replace or disable the link. Expiration or disabling stops new claims. Access already granted stays in place until revoked separately.

Deleting a note removes its title and text from the live record and hides it from readers. An entry with its ID, revision and other details remains. Notes also disappear from normal access 90 days after creation. Creating another note clears expired note content in that workspace as part of the save. There is no scheduled removal of expired content or leftover records. Copies people already made can remain.

## 5. Vault Example

Your browser encrypts Vault notes before sending them for synchronization. The service can store and return encrypted notes and backups. It does not hold the keys needed to read the notes. Signing in to Stack and unlocking Vault are separate steps.

The server can still see account and access details, and identifiers for workspaces, vaults, items, stored copies, devices, key recipients and operations. It can see public device keys and credential details, enrollment and pairing records and proofs, key and format versions, revisions, sync positions and signed checkpoints, encrypted sizes, record types and deletion flags, device status, and dates such as creation, changes, approval and revocation. This information lets it manage access, syncing, backups and recovery.

The browser's on-device database keeps encrypted notes and pending edits, sync and device records, and protected copies of keys. There is no set expiry for this storage. An unlocked tab can hold readable content and usable keys in memory. Vault supports compatible passkeys and, where offered, a local PIN. You can link another browser from a device that can already open the vault. For a vault with a verified recovery backup, you can use its 12 recovery words with recent account verification. The words are generated and used on your device. If you copy them, they can stay on the clipboard. Resetting your account password does not unlock Vault. If you lose every usable key and recovery method, you can lose access permanently.

## 6. Vault deletion and history

The sync service supports item deletion. The current Vault Example screen offers deletion of the whole vault. In routine maintenance, sync history and the encrypted record of a deleted item are eligible for removal only after they have aged at least **30 days**. That is the earliest possible removal, with no deadline. Removal also requires a signed checkpoint from a currently authorized device confirming the relevant sync state, and an explicit cleanup run. No automatic Vault history cleanup is configured. A small marker remains for as long as the vault exists. It keeps the item ID, revision, dates and other sync details. It carries no note content and prevents an old copy from bringing back a deleted item.

To delete a whole vault, the owner confirms the choice after recently verifying their identity. Once deletion starts, the service blocks normal access and removes the recovery copies. It deletes the vault's encrypted cloud objects and then its live database records. An interrupted deletion can need a retry. This applies only to the selected vault. Your browser tries to clear the local keys and associated data it manages for that vault. Encrypted data can remain on this or other devices. [UNCONFIRMED: Provider backups, database recovery logs, stored object versions and when those copies expire.]

## 7. Diagnostics and your choices

Stack uses diagnostics for reliability, performance and errors. The server can record predefined operation names, timing, status and outcome categories, HTTP status and random IDs for a request or related operations. Account email delivery and live updates can also generate these diagnostics. Server diagnostics are independent of your browser choice.

On the public site, sign-in and the dashboard, automatic browser sharing starts off. Where offered, **Share** turns on browser error reports, performance measurements, predefined feature activity and visit counting for that site address. **No thanks** in Privacy settings stops future automatic sharing and drops reports that have not yet reached the final sharing check. Global Privacy Control or Do Not Track blocks automatic sharing even if you previously chose Share. If the browser cannot save your choice, automatic sharing stays off. Document load measurements require permission when the page starts. Sharing does not backfill earlier activity. A request already sent may still finish. The configured Vault address has no browser reporting intake.

Browser diagnostics contain fixed categories such as screen, error type or activity, and measurements such as load time. An error can include an approved application file reference and line and column numbers, or a short-lived link to the related server operation. With automatic sharing off, the page can keep up to five short error summaries in memory for up to five minutes. You can review, send or discard them one at a time. Sending one does not enable automatic sharing.

These application diagnostics exclude raw page addresses and queries, IP addresses, browser identification strings, cookies, credentials, request and response contents, account and resource identifiers, note and email content, and original exception messages and stacks. Stack's server is configured to send diagnostics to a private Jaeger store. That store is configured to expire trace records after **48 hours**, and the dashboard looks back at most 48 hours. This limit applies to availability in the configured trace store. It does not guarantee disk erasure or set a limit for logs or backups. [UNCONFIRMED: Live trace expiry and logs kept by the hosting platform, including what they contain and how long they stay.]

## 8. Visit counts

After you allow automatic sharing, Stack counts views of the public home, architecture, documentation and UI pages, plus app foundations and the dashboard. It stores daily totals by page category and language. The counting request sends no cookies or per-person identifiers. The totals count views and cannot tell us how many different people visited. Sign-in, Cloud and Vault have no visit category.

The next accepted view prunes totals dated 90 or more days earlier, using UTC dates. Both the public site and app contribute to the same counters. If views stop, old rows can stay until another view is accepted. **90 days is not a strict maximum.**

## 9. Services Stack connects to

- **In your browser.** If Google sign-in is enabled, the sign-in site can load Google's script to display the Google button. This happens automatically when an eligible sign-in, sign-up, linking or identity confirmation screen shows the button and Stack has started the Google request successfully. It can happen before you click that button and is independent of the browser sharing choice. Google receives the connection and the requested button language. If you use the button, Google supplies the identity token to Stack. External links, such as GitHub, take you to another service when you follow them.
- **From the server.** The repository configures Railway to host Stack and its PostgreSQL database, Redis queue and live updates, private Vault object storage and private Jaeger diagnostics. Vault storage requests go through Stack's server. When checking Google tokens, the server can fetch Google's public verification keys. The mail worker sends the recipient address and email contents to the configured mail service.
- [UNCONFIRMED: Which integrations and settings are active in production, provider contracts, actual processing and storage locations, and any international transfers and safeguards.]

## 10. Security limits

An unlocked vault, a compromised device, a malicious browser extension or tampered application code can expose readable notes and keys. A PIN provides less protection than a passkey if someone has copied your encrypted local data. Locking limits access through the app. It cannot guarantee that memory has been erased. Removing a device or deleting content cannot recall copies already made. Loss of browser storage can remove access to local copies and keys. We cannot promise complete security, successful recovery or immediate erasure from every copy.

## Open before publishing

- [UNCONFIRMED: Controller's legal name and contact details.]
- [UNCONFIRMED: Applicable jurisdiction, legal bases, privacy rights, request channel and handling of account data outside the app's controls.]
- [UNCONFIRMED: Minimum age and rules for children.]
- [UNCONFIRMED: Live deployment and enabled integrations, including Google, authenticator setup, mail and trace expiry.]
- [UNCONFIRMED: Provider identities where unspecified, contracts, actual locations, international transfers and safeguards.]
- [UNCONFIRMED: Provider backups, database recovery logs, stored object versions and their expiry.]
- [UNCONFIRMED: Hosting platform and mail provider logs, their contents and retention.]
- [UNCONFIRMED: Effective date.]
