# Native API contract

[openapi.json](openapi.json) is the OpenAPI 3.1.0 document for native clients. Point client generators at this file and declare a dependency on `shared-api-contract` in Nx. The API project owns generation and depends on the contract project so an API-only change can run the drift check without selecting native builds.

## Regenerate and check

From the workspace root, regenerate after changing a documented API route or schema, then commit the resulting JSON with the API change.

```sh
NX_DAEMON=false pnpm nx run web-api:api-contract-generate
NX_DAEMON=false pnpm nx run web-api:api-contract-check
```

Generation sorts object keys recursively, preserves array ordering, and writes two-space-indented JSON with a trailing newline. The check compares the full file and fails on drift or a missing copy.

## Production routes

The production gateway mounts the API at `/api`. The document uses that server base path and includes `/auth`, `/example/cloud`, and `/example/vault` operations. Split deployments serve these paths on their configured auth, app, and vault origins, with account operations on the app origin and vault passkey operations on the vault origin. Supply the appropriate origin and retain the session and CSRF requirements described by the operations.

The production vault router mounts its recovery, pairing, device, and sync operations under `/example/vault`. Its workspace setup and deletion routes require configured object storage. The following operations are outside the native contract.

- `/admin/observability` and `/admin/observability/example` are operator endpoints.
- The vault retention `POST …/maintenance` route is for retention work. Its cloud counterpart returns `capability_unavailable`.
- Vault record list, export, read, and mutation are available only with the development harness. Cloud record operations are available in production and are included.
- API availability and document discovery, along with the standalone Google browser callback and pending routes, are outside this client contract.

The served `/openapi.json` keeps its existing document and its standalone or embedded base path.

## Native browser sign-in

Generate a PKCE verifier and random state in the app. Open `/{locale}/native/sign-in`
on the auth origin (the site origin in single mode) with `app`, `redirect`, `challenge`
(the base64url SHA-256 digest of the verifier), and `state`. After sign-in and explicit
confirmation, check the returned state and exchange the code within 60 seconds.

In the app's separate cookie jar, get a CSRF token from `GET /api/auth/session`.
Send `POST /api/auth/native/exchange` with `app`, the original `redirect`, `code`,
and `verifier`. Set `Origin` to the auth origin, include `X-CSRF-Token`, and optionally
identify the client with `X-Client-Platform` (`android`, `ios`, `macos`, `windows`,
`linux`, or `web`). Retain the new cookie and CSRF token from the exchange.

On split deployments, use that same jar to follow redirects from
`APP_ORIGIN/session/start?target=%2Fen%2Fhome` and
`VAULT_ORIGIN/session/start?target=%2Fen%2F`. The handoff sets host-specific cookies
for the app's session ID. Use `GET /api/auth/session` on each destination to read
its session view, and send that destination's Origin for mutations. In single
mode, the exchange cookie already applies to the combined host.

## Native client smoke builds

The [CI workflow](../../../.github/workflows/ci.yml) generates each client in a runner temporary directory and compiles it with a smoke source that resolves a vault pairing, auth session, and cloud workspace operation. Generated code and build outputs stay in the runner's temporary directory.

- **Swift OpenAPI Generator 1.14.4** uses a SwiftPM plugin and supports OpenAPI 3.1.0 directly. [Supported features](https://github.com/apple/swift-openapi-generator/blob/1.14.4/Sources/swift-openapi-generator/Documentation.docc/Articles/Supported-OpenAPI-features.md)
- **OpenAPI Generator 7.29.0** generates the Kotlin JVM OkHttp client and its Gradle project. Its OpenAPI 3.1 support is labeled beta, and the release includes fixes for 3.1 schema normalization. [Compatibility](https://github.com/OpenAPITools/openapi-generator#11---compatibility), [Release](https://github.com/OpenAPITools/openapi-generator/releases/tag/v7.29.0), [Kotlin options](https://openapi-generator.tech/docs/generators/kotlin/)
- **Kiota 1.40.0** generates C# and Go request builders from the same OpenAPI 3.1 document. [Support history](https://github.com/microsoft/kiota/blob/main/CHANGELOG.md#1240---2025-03-12), [Release](https://github.com/microsoft/kiota/releases/tag/v1.40.0), [C# quickstart](https://learn.microsoft.com/en-us/openapi/kiota/quickstarts/dotnet), [Go quickstart](https://learn.microsoft.com/en-us/openapi/kiota/quickstarts/go)

Configure generator compatibility in the client build. The contract uses the API's request and response schemas as defined.

The Swift smoke build removes `contentEncoding: base64url` from a temporary copy because OpenAPIKit cannot parse that value, and the vault passkey `credentialIds` remain strings.

### Kiota limitations

The Go smoke build removes the `base64url` format hint from string array items in a temporary copy. Kiota otherwise treats the vault passkey `credentialIds` as a collection of byte arrays, for which the Go runtime lacks a serialization writer method. The Go client handles these IDs as strings. The copy preserves the encoding and pattern, and the published document retains the format hint. [Kiota type mappings](https://learn.microsoft.com/en-us/openapi/kiota/serialization#types-mapping), [Go writer interface](https://github.com/microsoft/kiota-abstractions-go/blob/v1.12.4/serialization/serialization_writer.go)

The C# and Go smoke builds check compilation. For vault sync, use explicit JSON request and response models. Kiota treats the untagged `anyOf` variants as a combined model, initializing both response variants and assigning shared fields to only one. The active variant can be incomplete.

- `POST …/sync/pull` accepts either a single `protocol` or a `protocols` offer. Send exactly one. The HTTP 200 body is either an event page (`events`) or a recovery snapshot (`units`). Both carry `protocol: 1`.
- `POST …/sync/push` returns either a negotiated receipt or the legacy head in HTTP 200. Read `cursor` and `checkpoint` from the JSON object and use the presence of `protocol` to distinguish the receipt.
- The pull and push bodies also contain nested scope objects, and pull can return them in events and recovery data. Dispatch those objects using their existing `kind` field. Kiota requires discriminator metadata to select the concrete object automatically. [Kiota discriminator behavior](https://learn.microsoft.com/en-us/openapi/kiota/experience#heterogeneous-collection)
