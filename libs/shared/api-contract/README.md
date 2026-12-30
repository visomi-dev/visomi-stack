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

## Native client smoke builds

The [CI workflow](../../../.github/workflows/ci.yml) generates each client in a runner temporary directory and compiles it with a smoke source that resolves a vault pairing, auth session, and cloud workspace operation. Generated code and build outputs stay in the runner's temporary directory.

- **Swift OpenAPI Generator 1.14.4** uses a SwiftPM plugin and supports OpenAPI 3.1.0 directly. [Supported features](https://github.com/apple/swift-openapi-generator/blob/1.14.4/Sources/swift-openapi-generator/Documentation.docc/Articles/Supported-OpenAPI-features.md)
- **OpenAPI Generator 7.29.0** generates the Kotlin JVM OkHttp client and its Gradle project. Its OpenAPI 3.1 support is labeled beta, and the release includes fixes for 3.1 schema normalization. [Compatibility](https://github.com/OpenAPITools/openapi-generator#11---compatibility), [Release](https://github.com/OpenAPITools/openapi-generator/releases/tag/v7.29.0), [Kotlin options](https://openapi-generator.tech/docs/generators/kotlin/)
- **Kiota 1.40.0** generates C# and Go request builders from the same OpenAPI 3.1 document. [Support history](https://github.com/microsoft/kiota/blob/main/CHANGELOG.md#1240---2025-03-12), [Release](https://github.com/microsoft/kiota/releases/tag/v1.40.0), [C# quickstart](https://learn.microsoft.com/en-us/openapi/kiota/quickstarts/dotnet), [Go quickstart](https://learn.microsoft.com/en-us/openapi/kiota/quickstarts/go)

Configure generator compatibility in the client build. The contract uses the API's request and response schemas as defined.
