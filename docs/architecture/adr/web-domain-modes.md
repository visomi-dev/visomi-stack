---
title: Web domain modes
status: Accepted
date: 2026-12-28
owners: Product owner
related: [VIS-585]
---

# Web domain modes

## Context

The public site, account and vault can share one gateway. Using multiple
origins adds session handoffs and cross-origin navigation. It also gives
the vault a browser-enforced boundary against code running on the public
site, account or sign-in pages.

## Decision

Default to one public origin. Serve the Astro site at its existing localized
paths and load auth, account and vault in one Angular app under
`/app/{en,es}/`. Use one host-only session cookie and keep separate account
and vault unlock credentials under the site's RP ID.

Require a CSP without third-party sources for every document on the shared
origin. Google sign-in uses a top-level authorization redirect with a
server-side code exchange. Use split mode when a surface needs third-party
scripts. It keeps the public site, auth, app and vault on distinct origins
with separate auth and vault RP IDs.

## Consequences

- Sign-in, account and vault share a session and can navigate without
  cross-origin handoffs. The vault clears unlocked custody on exit and browser
  telemetry pauses on vault routes.
- Path prefixes provide routing only. Code running on any page of the shared
  origin, including the public site, can access same-origin browser storage
  and ask the authenticator for a vault credential's PRF output, subject to
  WebAuthn's user checks. A compromised same-origin script can call vault
  endpoints with the user's authority. CSP reduces the paths for injecting or
  loading malicious code. It cannot contain malicious code already running on
  that origin. Split mode provides the extra origin and RP boundary.
- Purpose checks prevent vault credentials from establishing an account
  session. The browser may offer both credentials in a picker for the shared
  RP ID. Vault credentials created there carry a distinct label.
- Switching origins requires fresh sign-in from the destination and
  planning for RP-bound passkeys and origin-bound device custody. The gateway
  can preserve document links through retired-host redirects. These redirects
  carry no credentials or local vault state.

## Alternatives considered

Keeping split mode as the default would preserve a browser boundary for every
deployment and require handoffs and multiple domains even when all scripts are
first-party. Split mode remains available for deployments that need that boundary.

Allowing third-party scripts on the shared origin would give them the same
browser authority as first-party code. The shared-origin policy excludes them.

## Switching modes

For one origin set `SITE_ORIGIN` and remove `AUTH_ORIGIN`, `APP_ORIGIN` and
`VAULT_ORIGIN`. Optional `REDIRECT_AUTH_ORIGIN`, `REDIRECT_APP_ORIGIN` and
`REDIRECT_VAULT_ORIGIN` direct old document links through the cache-clearing
`/moved` hop. For split mode, set all four surface origins and remove the three
redirect settings. Remove RP ID overrides or set them to match their new
hostnames.

Use the [deployment guide](../../deployment.md#switch-domain-modes) for the
exact production variables and recovery prerequisites. See
[Vault passkey options](vault-passkey-options.md) for the credential boundary.
