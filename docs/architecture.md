# Architecture

Visomi Stack is a reusable application foundation. The reboot proceeds through
small, agreed changes; this document records the current state separately from
the intended architecture. It is not an implementation plan or a feature inventory
for the previous stack.

## What exists today

```text
apps/
  jobs/
    worker/       # jobs-worker: BullMQ consumer and SMTP startup
  web/
    api/          # web-api: Express factory and standalone startup
    gateway/      # web-gateway: compiled application host
    auth/         # web-auth: Angular SSR sign-in and WebAuthn account ceremonies
    app/          # web-app: Angular SSR account and Cloud Example
    vault/        # web-vault: Angular SSR Vault Example
    site/         # web-site: Astro public website
    realtime/     # web-realtime: Socket.IO composition and standalone startup
    edge/         # web-edge: Cloudflare malformed-path guard
libs/
  backend/db/            # PostgreSQL, Drizzle schemas, and migrations
  backend/shared/        # dependency injection, mail, and realtime transport
  shared/db/             # persistence policy and shared contracts
  web/backend/shared/    # HTTP infrastructure and observability
  web/frontend/db/       # browser vault, custody, and sync
  web/frontend/ui/       # shared UI and framework adapters
  web/shared/observability/ # browser policy and Jaeger aggregation
  development/testing/   # isolated test fixtures and support
```

`apps/web/api/src/app.ts` exports `createApp()`. Calling it configures and returns
an Express application without opening a listener or initializing telemetry.
`main.ts` owns standalone telemetry initialization, listening, SIGINT/SIGTERM
handling, HTTP draining, and bounded telemetry shutdown. The public `GET /` endpoint returns a static JSON greeting. The authentication
capability provides passkey and password signup/sign-in, email verification,
Google account unification, TOTP and backup codes, restricted recovery/device
enrollment, and method/session management under `/auth`, backed by PostgreSQL. Unknown routes and
application errors return fixed responses. See the [API guide](../apps/web/api/README.md)
for the schema, migration commands and managed/inherited ownership contract.
Sessions expire 30 days after creation. API mutations require the owning origin and a session-bound CSRF token.

`backend-shared` exposes the pinned `injection-js` DI surface and mail resource
tokens. Auth composes a graph per runtime, with property-injected services
and explicit value providers. Observability uses the same DI surface only when its
owner initializes it. Backend projects disable decorators and metadata emission;
DI does not load a metadata polyfill. The HTTP factories retain explicit arguments,
and executable resource ownership and the existing observability registry are
preserved. No request-wide ambient injector is introduced.

Auth is organized by capability under `auth/password`, `email`, `passkeys`,
`google`, `totp`, `recovery`, `devices`, `sessions` and `methods`. Each owns its
`router.ts`, an injectable `controller.ts` class, `service.ts`, `contract.ts` and
capability tests.
Password hashing, email normalization, TOTP secrets and session storage stay with
their owning capability. Configuration, identity/authorization invariants, shared
proofs, HTTP helpers, request limits and notification orchestration live in
`auth/shared`. Runtime/router composition stays at the auth root. The scoped
injector shares dependencies across capabilities and keeps separate runtimes
isolated. `SessionResponses` handles HTTP authentication responses without a
controller depending on the whole auth runtime. Controllers capture dependencies
at construction and keep each request's state in method arguments/local variables.
Cross-capability behavior is verified through the API integration suite. Reusable
`anonymous`, `authenticated` and `authorized` middleware can guard a route or a
router. Permission arrays are evaluated individually against an injected policy
with the current principal/request context; predicates can check additional
requirements. The boundary is ready for ABAC without introducing policy storage
or adding static permission claims to sessions. Domain mutation checks remain
transactional.

`web-backend-shared` provides the route-contract adapter and OpenAPI generator.
Each contract's Zod request object supplies native `z.input`/`z.output` types,
runtime validation and documentation. The controller receives parsed output
without casts. Operation method/path metadata is shared with route registration;
response schemas describe the existing wire format. The API assembles its document
without resources at `/openapi.json` in the standalone API. The gateway applies route allowlists for the selected mode. Raw validation errors are
translated to controlled public codes and never captured by telemetry.

`libs/backend/db/drizzle.config.ts` configures Drizzle at the library root.
`libs/backend/db/src/lib/` owns domain schemas and one migration history for all backend
modules. The API imports its
authentication schema through `@visomi-stack/backend-db`. Database initialization remains
explicit: each executable creates and closes its own pool and supplies it to the
modules it composes. Imports do not open connections or run migrations; separate
processes share PostgreSQL state, not JavaScript resources.

`libs/backend/shared/src/lib/mail/` owns SMTP delivery, typed authentication mail
content, MJML templates, escaped HTML/plain-text rendering and generated resources.
Its `emails-build` target runs before the API and worker builds. Auth decides when
to send. API and gateway startup inject a BullMQ producer when configured, or
SMTP for direct delivery. The worker owns consumer and SMTP lifecycles and
registers the mail handler. See [background jobs](background-jobs.md).

The API's Rolldown build preserves named `app` and `main` entries with stable
`app.js` and `main.js` filenames, CommonJS output, external runtime dependencies,
and public application exports. Generated `package.json` explicitly declares
`type: commonjs` and directs package imports to `app.js`. Shared chunks belong
to the deployment artifact and must be copied with both entries.

The gateway imports the compiled API's `app.js`, never API TypeScript source or
`main.js`. Its ESM build emits stable `app.js` and `main.js` entries with
`type: module` metadata. Native ESM imports the API's existing CommonJS public
exports without changing that API contract. Preserve both complete sibling output
directories and their declared runtime dependencies.

`createGatewayApp()` composes Express without starting resources. Gateway
`main.ts` owns the listener, telemetry, optional mail producer or SMTP transport,
and optional database pool. It creates one auth runtime. The gateway applies its
middleware on localized Angular documents for SSR and passes the runtime to the compiled
`/api` mount with `authMode: managed`. Helmet policy and HTTP error classes/handling live in
`web-backend-shared/src/lib/http/`. The API also delegates headers and error
responses through explicit `helmetMode: inherited` and `errorMode: inherited`;
standalone defaults manage both. The host installs Helmet before authentication
and routes, then installs the shared error handler last. Domain-specific failure
translation stays with auth. Where HTTP telemetry is enabled, both bundles share
one observability instance and emit one completion record per request. Shutdown drains HTTP work, closes owned
resources, and flushes telemetry. Auth routes fail closed without a configured
database. The gateway also serves compiled Astro public pages at `/en/` and `/es/`,
with `/` redirecting to English. It serves Angular SSR and attaches Socket.IO
to the same HTTP listener when authentication is configured. Compiled gateway
tests exercise PostgreSQL, WebAuthn, and queued email verification. Compose
runs the database initializer before starting the gateway.

## Public and vault origins

The gateway defaults to one origin. The layouts below use English paths. Spanish
uses `es` in place of `en`.

| Surface                   | Single mode at `SITE_ORIGIN`               | Split mode                                             |
| ------------------------- | ------------------------------------------ | ------------------------------------------------------ |
| Site                      | `/en/`                                     | `SITE_ORIGIN/en/`                                      |
| Auth                      | `/app/en/auth/sign-in`                     | `AUTH_ORIGIN/en/sign-in`                               |
| Account and Cloud Example | `/app/en/home`, `/app/en/db-example/cloud` | `APP_ORIGIN/en/home`, `APP_ORIGIN/en/db-example/cloud` |
| Vault Example             | `/app/en/vault`, `/app/en/vault/unlock`    | `VAULT_ORIGIN/en/`, `VAULT_ORIGIN/en/unlock`           |

In single mode, one Angular app loads the auth and vault route groups and uses
one host-only session cookie. Account and vault passkeys share the site's RP ID
and keep separate credentials and purposes. Every document has a CSP with no
third-party sources. All Angular documents use nonces and allow WebAssembly
compilation because client navigation retains the initial document's policy.
Google uses a top-level authorization redirect and returns to
`SITE_ORIGIN/api/auth/google/callback`. It requires both `GOOGLE_AUTH_CLIENT_ID`
and the server-only `GOOGLE_AUTH_CLIENT_SECRET`.

Split mode keeps three Angular host roots. App and vault redeem one-time
PostgreSQL handoffs with a 60-second lifetime, bound to the destination origin
and a browser proof. Separate host-only cookies and signing keys resolve to the
same session. Account and vault passkeys use their respective hostnames as RP IDs.
Only the vault allows WebAssembly compilation. When enabled, Google Identity
Services loads only on auth.

The gateway checks exact hosts, request origins and API route allowlists. API
routes run on the single origin or the owning split host. Browser telemetry
pauses during vault navigation and resumes outside the vault in single mode.
Split mode excludes the entire vault host from telemetry. Vault documents and
vault API operations are excluded from HTTP telemetry in both modes.

Vault data requests have a separate per-address rate limit from authentication
in both modes. Both count against the same service-wide limit.
The gateway limits requests that reach its application session middleware
to 300 per minute per client address, including single-mode requests to
`/app` and `/app/` that restore a session. This in-memory budget is separate
from the API budgets, with one for the single-mode app and one per Angular
host in split mode.

Legacy localized auth and vault links use 302 redirects with
`Cache-Control: no-store`. In split mode the site redirects legacy `/app/{en,es}/…`
links to the configured surface. In single mode optional retired hosts redirect
document requests through `/moved/{en,es}/…` to the corresponding app page,
preserving the query. The intermediate response sends `Clear-Site-Data: "cache"`
to clear a cached permanent redirect from the site to a retired host.

See the [web domain ADR](architecture/adr/web-domain-modes.md) for the change in
browser isolation and the [deployment guide](deployment.md#switch-domain-modes)
for the configuration in each direction.

## Screaming Architecture and Domain-Driven Design

This is the architectural direction for feature development. Top-level feature
folders should name business domains and capabilities, so the code's organization
communicates what the system does. Do not organize all features into global
`controllers/`, `services/`, and `repositories/` folders. Keep each domain's
behavior, contracts, and domain-specific infrastructure close to its owner.

Make domain boundaries explicit and use their public entry points. Put genuinely
cross-cutting runtime infrastructure in `libs/web/backend/shared`; observability
is the current concrete example. The library's `src/lib/observability/lib/` owns
the facade and privacy policy; `middleware/` contains its Express adapter.
There is no duplicate API-local telemetry implementation or empty feature hierarchy.

The current repository is evidence for runtime composition and shared infrastructure,
not for completed business domains. Introduce aggregates, repositories, interfaces,
or additional layers only when current requirements justify them. Neither the
legacy stack's domain model nor Nive's product behavior establishes a requirement here.

## Observability ownership and privacy

The shared library exposes `initializeObservability`, `currentObservability`,
`httpObservability`, and `operationalErrorHandler`. The returned facade provides
controlled runtime events, request correlation, job context capture/execution,
and shutdown. Pino writes structured logs; OpenTelemetry supplies explicit spans,
async context, request/job counters, and duration histograms in seconds.
The integration owns its context manager and providers without registering global
providers. Feature code uses the facade, so unaudited instrumentation cannot feed
its sinks through global SDK access.

`initializeObservability()` constructs an internal `ObservabilityRuntime` class;
the exported `Observability` type remains the consumer contract. Its public methods
are bound to preserve detached callback usage.

Initialize once from the process's owning startup path. A process registry reuses
the same facade across separately bundled copies of the shared library; the first
owner chooses service metadata and local sinks. Embedded `createApp()` reuses that
runtime or accepts it explicitly. It never initializes a second SDK. A bare factory
without an initialized or supplied facade remains uninstrumented. The owner drains
its application work before shutting down telemetry; consumers do not shut down
their host's runtime.

HTTP middleware generates a random request ID at the public boundary. The first
middleware instance owns one span and one completion record across finish/close;
later instances re-enter its context without duplicating output. All public HTTP
requests start fresh traces. External request IDs, trace headers, and baggage are
ignored. Fixed `client_error`, `server_error`, and `aborted` outcomes distinguish
failures without recording exceptions.

Telemetry uses explicit field and value allowlists:

- Resources contain only approved service name, release version, and environment.
- Logs contain fixed event/message names, outcomes or controlled codes, optional
  HTTP status and duration, and generated request/trace/span IDs. Pino host/PID
  bindings are disabled.
- Mail spans use the fixed name `job.execute` with a reviewed operation and outcome.
  HTTP spans use `http.request` and can add HTTP status, feature, and error category.
  The browser error boundary below defines the separate `frontend.error` allowlist.
  The facade excludes raw exceptions, events, links, arbitrary attributes, and
  data-bearing resource detectors.
- Metric labels contain operation, outcome, and optional HTTP status. Identifiers
  are never labels. Each counter or duration histogram has a single implementation.

Bodies, cookies, tokens, IPs, user agents, customer identifiers (including hashes),
actual URLs/query strings, SQL containing data, Redis keys, job payloads, and raw
exception messages/stacks are excluded from every signal. There is no broad
auto-instrumentation, Morgan, pino-http, or automatic resource discovery.

`captureJobContext()` returns only versioned request/trace/span IDs. Store that
technical carrier separately from domain payloads in a trusted queue boundary;
`runJob(carrier, work)` rebuilds context from the allowlisted fields and preserves
the application's result or error. It accepts no baggage or trace-state fields.
The carrier is correlation metadata, never authentication or authorization. Do not
populate it from public request bodies. The mail worker restores the API trace
for each delivery attempt with a `job.execute` span labeled `mail.deliver`.
The [Jaeger dashboard](observability-dashboard.md) queries that span under
the `worker` service.

Logs default to local JSON output. Trusted startup options allow local test sinks.
An explicitly opted-in OTLP/HTTP protobuf exporter uses the same private
provider and capture policy, with bounded batching and transport timeouts. It
ignores environment-driven resource attributes and never registers instrumentations.
Optional span export uses an authenticated private OTLP receiver. Platform-managed
telemetry must independently satisfy the [capture policy](deployment.md#observability).
Shutdown is idempotent and bounded (one second by default, at most
five seconds); failures cannot rewrite application results or expose raw errors.

## Runtime boundaries

| Boundary    | Nx project     | Location            | Responsibility                                                                                |
| ----------- | -------------- | ------------------- | --------------------------------------------------------------------------------------------- |
| Public site | `web-site`     | `apps/web/site`     | Astro public pages and blog at `/en/` and `/es/`.                                             |
| Auth        | `web-auth`     | `apps/web/auth`     | Angular SSR for account authentication and passkey ceremonies.                                |
| Application | `web-app`      | `apps/web/app`      | Angular SSR for account, security, administration and the Cloud Example.                      |
| Vault       | `web-vault`    | `apps/web/vault`    | Angular SSR for the Vault Example, device pairing and local custody.                          |
| API         | `web-api`      | `apps/web/api`      | Express endpoints at `/` standalone and `/api` through the gateway.                           |
| Gateway     | `web-gateway`  | `apps/web/gateway`  | Single-origin or split-origin routing on one listener.                                        |
| Worker      | `jobs-worker`  | `apps/jobs/worker`  | Separate executable for background delivery. Each domain owns its job contracts and handlers. |
| Realtime    | `web-realtime` | `apps/web/realtime` | Socket.IO at `/socket.io` on the single origin or split vault host.                           |

## Infrastructure decisions

PostgreSQL and Drizzle own durable authentication and persistence. Realtime
notifications use an in-process transport by default. `REALTIME_REDIS_URL`
selects Redis publish/subscribe. BullMQ uses the same Redis service where
configured, through its own `QUEUE_REDIS_URL` and connections. The current queue
handles authentication mail. The Vault example uses an optional S3-compatible
object store, including MinIO in local Compose. See
[Vault and Cloud examples](persistence-examples.md).

Run `pnpm nx run nx-stack:stack-check` to check this repository against Stack v0.
The [checker README](../libs/tooling/nx-stack/README.md) documents the rules,
baseline, and exceptions. The accepted design is in the
[Stack conformance ADR](architecture/adr/stack-conformance.md).

## Decisions still open

- Product-specific authentication rules, authorization policies, and tenant boundaries.
- Adapter and protocol choices beyond the implemented persistence and sync profiles.
  The [SaaS, zero-knowledge, and hybrid ADR](architecture/adr/persistence-saas-zk-hybrid.md) is provisional.
- Queue and realtime contracts and delivery guarantees for additional capabilities,
  plus worker scaling and operations as workload grows.
- Product UI composition, PWA behavior, and local-agent integration.
- Hosting, ingress, deployment, and telemetry requirements beyond the current
  Railway, Cloudflare, and private Jaeger configuration.

## Reference boundaries

The previous Visomi Stack provides historical requirements and design rationale.
Its implementation descriptions, accepted ADRs, test results, and production
claims do not automatically apply to this reboot. Conflicting or superseded
documents require a fresh decision before adoption.

Nive is an important implementation reference for later work. Reusable platform
behavior should be assessed individually; its financial, shopping, household,
and other product-specific behavior is outside the stack unless explicitly agreed.
Both reference projects remain read-only for this reboot step.

Update these documents as capabilities land. Add a separate decision record only
when a consequential choice needs lasting rationale; routine work does not require
a spec collection.

Shared styling, themes and the current frontend runtime boundaries are documented
in [Web foundations](web-foundations.md).

### Browser error boundary

Angular and Astro own their framework adapters around `web-shared-observability`,
a portable browser capture policy. The gateway and the separate Angular Node
executable compose the shared backend intake with their own build asset allowlist,
process-local signing key and executable-owned observability runtime. Neither
frontend imports a backend runtime into its browser bundle.

`frontend.error` is an explicitly allowlisted operation. The server accepts only
bounded error categories and page labels, independently verifies source references
against immutable build assets, and exports through the private OTLP exporter.
Signed, expiring references can correlate an observed failed API request with a
browser error; arbitrary incoming client trace context is never trusted. Source
maps remain private build artifacts and can be resolved locally using the
operator tool described in [Deployment and telemetry](deployment.md#browser-error-reporting).
The complete capture and delivery limits are documented there.

## Web Push

The vault's Notifications page owns the browser preference. The same settings and
API run under the Angular mount in single-origin mode and on the vault host in
split mode. The API stores one subscription per session and one owner per
endpoint. Logout, session and device revocation, device deletion, and user
deletion remove the corresponding registrations.

The delivery module in `@visomi-stack/backend-shared/web-push` can be imported
without loading the API. The transport accepts only known push-service hosts
and sends only a version and an application-defined notice kind. Stack's
definition provides the icon, message IDs and routes for `test` and
`activity`. The locale-scoped browser service worker presents a system
notification. A click routes inside an open Angular document or opens the
localized target when no app window handles the click. Push requests, delivery,
and browser events stay outside telemetry.

See [Web Push deployment](deployment.md#web-push) for configuration and removal.
