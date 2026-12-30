# Go vault protocol

The Go module implements the client primitives and value-based replica transitions for the
[persistence wire contract](../../../docs/architecture/contracts/persistence-v1.md),
[keys and sync contract](../../../docs/architecture/contracts/persistence-keys-sync.md), and
[offline PIN profile](../../../docs/architecture/contracts/offline-pin.md).
Go 1.27.5 is pinned in `go.mod`. See the [Go release history](https://go.dev/doc/devel/release#go1.27.0).

## Integration

Go applications import `github.com/visomi-dev/visomi-stack/libs/go/vault`. Protocol parsers
validate JSON and wire formats. `DeserializeDataEnvelope` enforces exact data envelope bytes,
including field order. Embedded envelopes use the object schema. Crypto failures return `vault.Code`.

- Supply the 32-byte authenticator PRF output or recovery-key secret to `Wrap` and `Unwrap`.
  For PIN, apply `DerivePIN` using the wrapper's method ID first. Clear caller-owned secret slices after use.
- Protect `Identity.ExportMaterial` using platform custody. `OpenRecoveryCopy` returns the authenticated
  identity frame and the copy's recipient and membership anchor. Check that anchor in the signed
  membership chain and confirm that the restored identity and signed approval agree before using any delivery.
- Verify the enrollment proof, its freshness and request authorization before accepting possession.
  Pin authenticated membership independently and compare the verified members with the advertised roster.
- Use `NewReplicaState` and `ReplicaContext` per authorized key domain and target. Supply all
  retained generation keys needed for replay. Compare and persist the returned state atomically
  with the input state. The caller sequences pulls and receipts and applies writer accounting.
  Acknowledge the outbox only after the authenticated stream has included the exact pending envelope.
- Pairing binds the enrollment proof and approver's membership snapshot. Each pairing state
  consumes one finish attempt. Call `Clear` on cancellation. The caller handles pairing expiry,
  transport, attempts, release of the approved delivery, and subsequent authorization.

## Native bindings

Run bindings on the CI platforms in [the workflow](../../../.github/workflows/ci.yml).
Use `gomobile bind` on `./vaultbridge` for production. Swift and Kotlin use
`NewSession` and `Invoke`. An empty `Result.Code` means success. A nil data span with
an empty code represents empty bytes. Include `./conformancebridge` only in conformance builds.

For C# and other C ABI consumers, build `./capi` with `-buildmode=c-shared` and use the
[capi header](capi/abi.h). `VaultNew` returns an owned integer handle. Invoke synchronously
and close it once, with no concurrent use during close. C keeps the input buffers alive until
the call returns. Copy the returned data or error, then call `VaultFree` on the intact result.
A successful empty plaintext uses a zero-length result. The managed caller owns any copies it
creates. Go byte clearing and the C result free use best-effort memory clearing.

The operation's JSON argument is UTF-8. Binary values in JSON are canonical, unpadded base64url.
Empty byte strings use an empty JSON string. `Invoke` returns raw bytes for data plaintext,
DEKs, PIN secrets, and identity material, and compact JSON for structured results.

| Operation                                              | Argument fields                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `seal` / `open`                                        | `key, context, plaintext` / `key, context, envelope`                                                                                        |
| `deserialize`                                          | `envelope` as canonical JSON text                                                                                                           |
| `wrap` / `unwrap`                                      | `secret, dek, context` / `secret, context, wrapped`                                                                                         |
| `derive-pin` / `new-operation`                         | `pin, methodId` / `unixMillis`                                                                                                              |
| `identity-new` / `identity-public`                     | Empty object / `material`                                                                                                                   |
| `prove` / `sign-action` / `sign-membership`            | `material, argument`. Argument is the challenge, `{action, body}` with already canonical body bytes as a JSON value, or `{payload, prior}`. |
| `sign-read` / `sign-write`                             | `material, argument`. Argument is `{action, read, csrf}` or `{action, write}`.                                                              |
| `verify-proof`                                         | The device proof directly                                                                                                                   |
| `seal-delivery` / `open-delivery`                      | `dek, binding` / `privateKey, binding, delivery`. The RSA private key uses PKCS#8 DER.                                                      |
| `seal-recovery` / `open-recovery`                      | `origin, binding, signer, material` / `copy, key, origin, ownerId, passphrase`                                                              |
| `membership`                                           | `membership, key, roster?`. Membership input is `{log, pin, ownerId}`.                                                                      |
| `verify-read` / `verify-write`                         | `read, csrf, signing` / `write, signing`                                                                                                    |
| `checkpoint` / `verify-checkpoint`                     | `state, key, target` / `context, membership, recoveryDeviceId, pin, recovery`                                                               |
| `replica`                                              | `kind, context, state` and the transition fields. See below.                                                                                |
| `pairing-start` / `pairing-answer`                     | `code?` / `code, proof, signer, message`. Start returns `{code, request}`. Answer returns the response string.                              |
| `pairing-finish` / `pairing-confirm` / `pairing-clear` | `proof, signer, message` / `message` / empty object. Finish returns the final message string.                                               |

Replica context fields are `key, target, minimumEpoch, dataKeys`. The key map uses decimal
generation strings. The available replica transitions are:

- `initial` returns an empty replica at generation and epoch one.
- `enqueue` takes `write, requireWriter?`.
- `resolve` takes `operationId, write, automatic?, requireWriter?`. Explicitly pass null to discard a pending write.
- `retry` returns the pending write or null. `acknowledge` takes `operationId`.
- `advance` takes an authorized `generation, epoch` floor.
- `apply` takes `pages, complete?, requireWriter?`. `recover` also takes
  `recovery, membership, recoveryDeviceId`. Both return `{state, error}` so a caller can persist
  authenticated history when writer reconciliation reports `writer-sync-required`.

## OPAQUE library evaluation

| Candidate                                                          | Version and maintenance                                                                                          | Licence and dependencies                                                                                                                                                                                                                                           | Protocol and audit evidence                                                                                                                                                                                                                             |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [bytemare/opaque](https://github.com/bytemare/opaque/tree/v0.18.0) | **v0.18.0**, released March 2026 and maintained by an RFC coauthor                                               | MIT. Pure Go. Its [module manifest](https://github.com/bytemare/opaque/blob/v0.18.0/go.mod) lists bytemare ECC, hash and KSF directly. Transitive primitives include ristretto255, Edwards25519, nistec, hash-to-curve, secp256k1 and Go's crypto and sys modules. | The tagged README identifies RFC 9807 and explicitly states that the library has had no independent audit. The release notes include earlier draft updates. The web interoperability tests are the acceptance check for this exact profile and version. |
| [Meta opaque-ke](https://github.com/meta/opaque-ke/tree/v4.0.0)    | **4.0.0**, pinned by the [Serenity source manifest](https://github.com/serenity-kit/opaque/blob/main/Cargo.toml) | MIT or Apache-2.0. Rust with RustCrypto dependencies. A native integration would also require Rust builds and a second FFI layer for every architecture.                                                                                                           | Upstream targets RFC 9807. Serenity links to a 7ASecurity review of its project in its [README](https://github.com/serenity-kit/opaque#benefits). That statement alone does not establish audit coverage of opaque-ke 4.0.0 or the Go integration.      |

The Go implementation uses bytemare with ristretto255 for the OPRF and 3DH, SHA-512,
empty OPAQUE context, and explicit client and server identifiers from the application's
[web pairing code](../../../apps/web/vault/src/app/db/example-pairing-code.ts).
Serenity 1.1.0's default KSF stretches the OPRF result to 64 bytes using Argon2id v19,
64 MiB, three passes, four lanes, and a 16-byte zero salt. The offline PIN and encrypted
recovery copy profiles use one lane and independent random salts.

Residual risks include defects in the Go dependency and its transitive primitives,
configuration drift between SDKs, short-code guessing through repeated online attempts,
and secret retention in managed heaps. Native interoperability and an independent
review of the Go integration and selected dependencies are release gates.

## Evidence and wire details

The fixture directory has eight JSON datasets plus its README. Go, Swift, Kotlin,
and C# assert the same case counts from the original JSON files, including all
19 steps across five sync transcripts. Swift and C# read the files directly. The Android
emulator reads them from a CI-only HTTP server bound to host loopback. Its instrumented
tests use the generated AAR and an x86-64 Android runtime with KVM.

The Go suite compares the exact recorded bytes, checks the negative cases, and seeds
the strict decoder fuzz test. The Node suite uses the repository's Serenity 1.1.0 and
web reference for pairing in both directions, wrong codes, and mutual envelope opening.

Go rejects malformed Unicode, including an unpaired UTF-16 surrogate escape. JavaScript's
object representation can hold a lone surrogate. Valid Unicode strings use JavaScript-style
JSON escaping and UTF-16 length accounting. The Go recovery origin check uses `net/url`.
Use a conventional absolute origin such as `https://vault.example` across clients.
Unusual URL spellings accepted by WHATWG URL parsing can differ. The Go implementation
also checks the enrollment RSA key during membership proof verification, matching the
standalone web device proof verifier. The browser membership adapter verifies only the
P-256 proof during membership replay. Go rejects duplicate members in every JSON decoder.
The TypeScript sync page schema accepts generation and epoch above 2,147,483,647,
but the browser's persisted pin schema and documented counters cap them there. Go
applies that limit when it parses a page.
