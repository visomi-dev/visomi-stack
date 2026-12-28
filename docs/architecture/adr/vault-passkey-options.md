---
title: Vault passkey options
status: The Stack keeps separate passkeys. The vault gateway is a documentation-only option.
date: 2026-12-28
owners: Product owner
related: [VIS-582, VIS-333, VIS-272]
---

# Vault passkey options

## Context

Account sign-in establishes a session. Vault unlock opens data protected by
keys held in the browser. The Stack uses separate passkeys for these operations.
Products built on the Stack can adopt Nive’s design, where one passkey belongs
to the zero-knowledge vault origin and also signs the person in to the app.
The app is outside the zero-knowledge boundary.

## Options

| Decision                 | Separate passkeys (Stack)                                                         | Vault gateway (Nive)                                     |
| ------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Credentials              | Account passkeys and dedicated vault unlock passkeys                              | At most one active passkey per account                   |
| Relying party ID (RP ID) | Site hostname in single mode. Auth and vault hostnames respectively in split mode | Exact vault hostname for both uses                       |
| Passkey sign-in          | Only account passkeys can sign in, on the site or split auth origin               | The vault origin handles passkey sign-in for the product |
| Vault unlock without PRF | Local PIN                                                                         | Local PIN, with the passkey still available for sign-in  |

The Stack stores vault credentials with purpose `vault-unlock`. Verifying one
requires an existing session and creates no sign-in session. Vault PRF output
stays in the browser.

In single mode every page shares the vault's origin and RP ID. Code on any page,
including the public site, can request the vault credential's PRF output subject
to WebAuthn's user checks. It can also access same-origin browser storage. The
server's credential-purpose check distinguishes sign-in from unlock without
isolating browser code. The strict CSP on every shared-origin document excludes
third-party scripts. Malicious first-party code on that origin still has the
vault page's browser authority. Use split mode to keep vault storage and
WebAuthn ceremonies behind a separate browser origin and RP. See the
[web domain ADR](web-domain-modes.md).

## When to choose each

Choose separate passkeys when the account and vault are distinct features, many
people never open a vault, or account access should be independent of the vault
origin. Choose the vault gateway when nearly everyone needs the vault right
after sign-in and two similar passkeys cause confusion. One passkey is easier
to manage, and only the vault origin can request the output that opens the data.
Adopting the gateway in the first release avoids a separate-passkey cutover.

## How the vault gateway works in Nive

1. **Credential ownership.** A partial unique index in PostgreSQL allows at most
   one active passkey per account. The vault origin alone runs this passkey’s
   WebAuthn ceremonies, in a top-level page, with its exact hostname as the RP ID.
2. **Sign-in and handoff.** To reach the app or auth origin with a passkey, the
   person signs in on the vault origin. The vault issues a one-use handoff code
   that expires after 60 seconds. The handoff binds the code to the destination
   origin and a browser-held proof and includes CSRF protection. The receiving
   origin gets the session and allowed return path, with no vault key material.
   Google and password sign-in stay on the auth origin. Account-only passkey
   sign-in uses the same credential without PRF.
3. **Server verification.** The server receives only signed WebAuthn fields.
   Strict schemas reject client extension results, and the verifier supplies
   an empty object in their place. PRF inputs and outputs stay in the browser.
4. **Vault unlock.** Personal and Household each have their own PRF input. Nive
   requests both in one prompt. If only the first output comes back, the second
   use prompts again with the same passkey. Nive rejects identical outputs. The
   browser derives a non-extractable wrapping key from each output with HKDF.
   Each wrapper is bound to the origin, account, credential, device and key
   scope. An unused key stays in memory for up to five minutes and is cleared
   on lock, sign-out, account change or page exit.
5. **Sign-up.** If credential creation returns PRF output, sign-up takes one
   prompt. Otherwise a second prompt can obtain it. Without PRF support, the
   passkey still signs in and a local PIN opens the vault.

## Rejected alternatives

- **Parent-domain RP ID.** Nive rejected it because every subdomain, including
  the public site, could request the credential’s PRF output.
  [WebAuthn RP ID](https://www.w3.org/TR/webauthn-3/#relying-party-identifier).
- **Related Origin Requests.** Nive rejected them because every origin added to
  the list could request the same credential’s PRF output.
  [WebAuthn Related Origin Requests](https://www.w3.org/TR/webauthn-3/#sctn-related-origins).

## Costs and limits

- Losing or compromising the single passkey affects both account and vault
  access. Passkey sign-in to the whole product depends on the vault origin.
- Separate PRF outputs prevent using a key for the wrong scope. Malicious code
  running in the vault page can still request those outputs.
  [WebAuthn PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension).
- The vault hostname must have no delegated child origins, because child hosts
  can use it as their RP ID.

## Recovery and replacement in Nive

- **New browser.** Passkey sync carries the credential without the encrypted
  device custody. A new browser still needs device approval or the 12 recovery
  words.
- **Replacement.** Prove control with the current passkey or an established
  TOTP factor. An email code qualifies only for accounts with a password and
  no established TOTP. Google or a password alone is insufficient. Each vault
  must have a PIN verified on that device or its 12-word recovery set up. The
  old passkey stays valid until the new one signs an assertion. Nive then
  revokes the old passkey and ends other sessions.
- **Lost passkey.** Accounts with neither a password nor linked Google can use
  an email code, plus TOTP when active, for a restricted five-minute session
  that can only register a replacement. The server refuses this recovery if
  any vault lacks its 12-word recovery setup. Account recovery restores sign-in
  access. Decrypting data still requires the 12 words or a linked device.

## Moving between options

Treat a change of origin or credential design as a credential and vault migration. Plan
enrollment for the target RP IDs and preserve vault access through an approved
device or recovery. Existing passkeys remain tied to their original RP IDs.
Nive’s migration rejects multiple active credentials per account and retired
credential purposes. Nive cut over by resetting accounts and local data.

## Evidence status

Stack behavior was checked against the source in this repository. The Nive
description is based on its `main` branch at commit `21adede8` (2026-12-27).
Verification on physical phones is incomplete (VIS-333 remains open).
