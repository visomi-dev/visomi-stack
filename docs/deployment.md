# Deployment and telemetry

This guide describes build artifacts, release verification and telemetry capture
contracts. Keep environment inventories, hosting-provider details, resource IDs,
regions, private endpoints, dashboard links and access instructions in private
operational records rather than public documentation.

## Build and runtime

The repository-root `Dockerfile` defaults to `APP_NAME=web-gateway`. Its Nx build
also builds the API, Angular app, auth and vault, Astro site, and realtime application.
Production dependencies are installed in a separate stage. The final image
preserves those compiled sibling artifacts, runs as the unprivileged `node`
user, and omits pnpm and root development tooling. The same Dockerfile can
select `web-api`, `web-realtime`, or `worker`. The worker image builds `jobs-worker`
and starts `dist/apps/jobs/worker/main.js`. The Node base is pinned by version and
multi-platform image digest. Compose defaults to the gateway and offers the
`mail-worker` profile for queued mail.

Application composition loads compiled sibling artifacts without starting extra
listeners. The owning executable initializes and closes process-wide resources.
Configure ingress, health checks and shutdown allowance in the target environment;
do not infer them from development-container settings.

The Cloudflare Worker in `apps/web/edge` validates percent encoding before an
upstream proxy can turn malformed paths into 502 responses. It returns 400 for
invalid paths and forwards valid requests unchanged. It has no request logging
or tracing. Its deployment, request-quota behavior and rollback are documented
in [the edge project](../apps/web/edge/README.md). Application releases do not
deploy this Worker.

The gateway also packages an explicit allowlist of versioned brand assets under
`/static/brand/`, independently of localized frontend builds. Its build prerequisite
checks the assets and their retention; the production smoke check verifies their
bytes and HTTP behavior. See [email branding and BIMI](email-branding.md) for the
mail-origin configuration, immutable URLs, rollback constraints and separate BIMI
activation requirements.

## CI and automatic deployments

`.github/workflows/ci.yml` runs on every PR and push to `main`:

1. `nrwl/nx-set-shas` resolves the last successful CI commit on `main` and the
   current head. The verification job uses full Git history.
2. `nx affected` selects lint, type checks, generated-email checks, builds, unit
   tests, and isolated PostgreSQL and Redis/SMTP integration tests from that shared range.
3. The same range selects regular E2E coverage and the production-container
   check. Pull requests also stress directly changed auth specs using the
   [PR diff](development.md#affected-end-to-end-specs). Each selected E2E
   project builds its own required artifacts.
4. The container task builds the worker and gateway images, checks public routes
   and CSS in both domain modes, runs the gateway with a read-only filesystem
   and temporary `/tmp`, verifies its unprivileged user and absence of build tools, and checks SIGTERM exit.

Pushes to `main` skip the native app, native client generation, and vault
binding jobs so Railway can deploy without waiting for native runners.
Manual `workflow_dispatch` runs use `run-many` for a full workspace check and
select every E2E project, the container, and all native and vault jobs. Actions
are pinned to verified upstream commit SHAs; update those SHAs deliberately with
their version comments.

The `required` job always runs. It accepts a skipped conditional job only when
selection explicitly said there was no work for that job. Missing selection,
failed verification, failed jobs, and cancelled jobs fail the gate. A docs-only
change can therefore pass without building unrelated applications. Do not add
workflow-level path filters that prevent this required status from being reported.

The active `required-ci` repository ruleset requires the `required` status from
GitHub Actions and an up-to-date branch before merge. It supplements the existing
`main` ruleset without replacing its security, coverage, or review rules.
The workflow cancels superseded PR runs, but never cancels `main` runs.

### Inputs and selection regression checks

Nx 24 selects tasks using inputs and consumed dependency outputs; `dependsOn`
alone only orders tasks. Browser and HTTP E2E targets declare
`{ "dependentTasksOutputFiles": "**/*", "transitive": true }` because they run
against compiled applications, including their JavaScript, CSS, assets and
metadata. `transitive` follows the complete build chain, such as website tests
→ gateway → API and Astro site. It is not a default required on every target.
The API and gateway compiled-artifact tests also consume these outputs, including
`.mjs`, `package.json` and source maps. Global styles and theme changes therefore
select website and Angular E2E, and changes to the gateway/API select the
website tests that actually serve through that gateway.

Shared tooling, dependency manifests, lockfile, TypeScript configuration, and CI
workflow changes are explicit shared inputs. The deployment validation target
also declares infrastructure definitions and deployment-tool inputs. Its regression tests query
Nx itself to check selection for shared styles, API/gateway changes, deployment
configuration, and docs-only changes. They also verify that Angular-only changes
do not select the gateway production image.

```sh
pnpm nx run web-gateway:deployment-check
pnpm nx show projects --affected -t e2e --files=styles.base.css --json
pnpm nx run web-gateway:container-check
# On development hosts with Podman instead of Docker:
CONTAINER_ENGINE=podman pnpm nx run web-gateway:container-check
```

The container check exercises both modes by default. Set
`CONTAINER_CHECK_MODE=single` or `CONTAINER_CHECK_MODE=split` to check one mode.

### Release selection

Keep release path filters aligned with the runtime dependency graph when adding
a mount, worker, library or executable. Filtering selects whether to build; the
container build still includes the complete compiled runtime. Do not use
`affected` inside a fresh image build to omit required dependencies.

## Infrastructure changes and release verification

Review infrastructure plans separately from application releases. Installing an
SDK or merging code does not authorize applying a plan or enabling telemetry.
Keep environment-specific selections and credentials in operator-controlled
configuration, outside the public documentation.

After a release passes its health checks, use the command for the deployed mode.
Pass only the site URL in single mode when no retired hosts are configured.
The three extra URLs are in auth, app, vault order. In single mode use an
empty argument for an unconfigured host before a configured one.

```sh
node tools/deployment/smoke.mjs --mode single https://stack.visomi.dev https://auth-stack.visomi.dev https://app-stack.visomi.dev https://vault-stack.visomi.dev
node tools/deployment/smoke.mjs --mode split https://stack.visomi.dev https://auth-stack.visomi.dev https://app-stack.visomi.dev https://vault-stack.visomi.dev
```

The smoke check covers localized Astro and Angular documents, compiled assets,
CSP, API routing and legacy redirects. In single mode it also checks the
retired-host redirect through `/moved`, including `Clear-Site-Data: "cache"`.
It uses public requests. Keep raw HTTP logs, headers and traces private.

## Host and authentication configuration

Production requires `SITE_ORIGIN`. Use exact HTTPS origins without trailing
slashes for public hosts. Set all three additional surface origins with distinct hostnames to
enable split mode. Partial split configuration, RP ID mismatches and combining
split origins with retired origins fail startup with
`gateway_configuration_invalid`. Optional retired origins must use distinct
hostnames in single mode.

The Railway definition targets single mode and keeps all four custom domains
on the gateway and all four hostnames in `NG_ALLOWED_HOSTS`. Keep their DNS and
TLS valid while the old domains serve redirects. `/healthz` is the gateway
health probe on active and retired hosts.

Provision a private PostgreSQL service through `DATABASE_URL` and supply a
random `SESSION_SECRET` of at least 32 bytes. Single mode uses one host-only
`__Host-visomi.sid` session cookie. In split mode, app and vault redeem
single-use, 60-second handoffs bound to a browser proof and destination.
The three host-only cookies share server revocation state.

The Railway profile and environment example select `AUTH_TRUST_PROXY=1-hop`.
That policy requires one sanitizing HTTP ingress, restricted private-network
callers, and no raw TCP exposure of the Node port. The nearest forwarded
address is trusted. Verified comma-separated proxy addresses or ranges are also
supported. For HTTPS SSR on each Angular host, requests must carry one matching
`Host`, `X-Forwarded-Host` and HTTPS `X-Forwarded-Proto`. The gateway rejects
unknown hosts and foreign browser origins.

Single mode applies CSP with no third-party sources to every document.
All Angular routes have the nonce and WebAssembly policy needed by the vault
during client navigation. Split mode uses isolated, nonce-based Angular CSP
and permits WebAssembly only on vault. Google Identity Services sources are
confined to the split auth host. See [Public and vault origins](architecture.md#public-and-vault-origins).

The official Angular Node adapter creates a separate Web Request. Network
identity headers, including `Forwarded`, `X-Forwarded-For` and the listed
provider IP/geo headers, are removed only from that rendering copy. Express
retains its original headers, raw headers and socket for sessions and rate
limits. Cookies, method/body, cancellation and request-scoped authentication
context are preserved. SSR engines are scoped to each composed application and
rendered responses are not cached, including when a parent owns Helmet.

Run the checked-in migrations as a release step before enabling the database-backed
service. Railway's gateway pre-deploy command runs `migrate.mjs` with the history
bundled in the production image. Local Compose uses the `database-init` service. See the
[API guide](../apps/web/api/README.md) and
[database initialization](development.md#container-database-initialization).
Email verification uses SMTP through the worker when `QUEUE_REDIS_URL` is set. See [background jobs](background-jobs.md).

The Cloud RLS migration uses PostgreSQL 16 or later. Run it with the gateway's
database login, which must own the persistence tables and be able to grant
`USAGE` on the `public` schema. A superuser or a login with `CREATEROLE` can
create `visomi_cloud_example_records` when it is absent. If the migration login
cannot create the role or administer an existing one, have a database administrator
provision the restricted role and grant that login membership with
`SET TRUE, INHERIT FALSE`. The migration owns the table grants and policies.

### Switch domain modes

Make the changes together in the gateway environment. Keep the four domain
attachments, `NG_ALLOWED_HOSTS`, `/healthz`, database and session secret.

| Variable                       | Single mode                                                  | Split mode                                        |
| ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------- |
| `SITE_ORIGIN`                  | `https://stack.visomi.dev`                                   | `https://stack.visomi.dev`                        |
| `AUTH_ORIGIN`                  | Remove                                                       | `https://auth-stack.visomi.dev`                   |
| `APP_ORIGIN`                   | Remove                                                       | `https://app-stack.visomi.dev`                    |
| `VAULT_ORIGIN`                 | Remove                                                       | `https://vault-stack.visomi.dev`                  |
| `REDIRECT_AUTH_ORIGIN`         | `https://auth-stack.visomi.dev`                              | Remove                                            |
| `REDIRECT_APP_ORIGIN`          | `https://app-stack.visomi.dev`                               | Remove                                            |
| `REDIRECT_VAULT_ORIGIN`        | `https://vault-stack.visomi.dev`                             | Remove                                            |
| `AUTH_RP_ID`                   | `stack.visomi.dev`                                           | `auth-stack.visomi.dev`                           |
| `VAULT_RP_ID`                  | `stack.visomi.dev`                                           | `vault-stack.visomi.dev`                          |
| `AUTH_ANDROID_PASSKEY_ORIGINS` | Optional comma-separated Android passkey origins             | Same as single mode                               |
| `GOOGLE_AUTH_CLIENT_ID`        | Keep or supply the OAuth web client ID                       | Keep or supply the GIS web client ID              |
| `GOOGLE_AUTH_CLIENT_SECRET`    | Supply the matching client secret privately to enable Google | Ignored. Keep it for a future switch or remove it |

Before enabling Google in single mode, register this exact authorized redirect
URI on the OAuth web client: `https://stack.visomi.dev/api/auth/google/callback`.
The API exchanges the authorization code on the server. If either credential
is missing, the Google button is hidden and other sign-in methods remain
available. For split mode, authorize `https://auth-stack.visomi.dev` as a
JavaScript origin for GIS. The API callback URI is unused in split mode.

Set `AUTH_ANDROID_PASSKEY_ORIGINS` on the gateway or standalone API to allow
Android passkey registration, sign-in and vault unlock alongside the web
origin for each ceremony. Use one `android:apk-key-hash:` origin per app signing
certificate, separated by commas with no whitespace. Leave the variable empty
for web-only ceremonies.

Copy the installed app's signing certificate SHA-256 fingerprint, for example
from Play Console if Google Play signs the app. Convert the colon-delimited hex
fingerprint directly to 43 unpadded base64url characters and add the origin
prefix. With the fingerprint in the shell variable `fingerprint`, run

```sh
node -p '"android:apk-key-hash:" + Buffer.from(process.argv[1].replaceAll(":", ""), "hex").toString("base64url")' "$fingerprint"
```

Never configure debug certificates in production. The native client still sends
the web `Origin` header for the corresponding surface on HTTP mutations.

Before changing modes, confirm that users have a sign-in method or account
recovery for the destination RP ID and a way to re-enroll their vault devices.
A switch requires a session on the destination origin.
Existing passkeys only work with their original RP IDs. Local browser storage
and custody wrappers stay on their original origin. Plan device enrollment
through a usable approval path or supported recovery, and verify that the
recovery copy is usable from the destination before relying on it.

Deploy a new release with the staged configuration and run the smoke command
for that mode. To go back, apply the split column together and run the split
smoke check. Credentials and custody created on the shared origin remain
bound to it.

## Web Push

Apply the database migrations, then configure these optional variables on the
API process or on the gateway process when it embeds the API.

- `WEB_PUSH_PUBLIC_KEY` and `WEB_PUSH_PRIVATE_KEY` hold the same VAPID key pair.
- `WEB_PUSH_SUBJECT` is the operator contact as a `mailto:` address or an
  `https:` URL. Keep the private key in the deployment's secret store.

The Railway definition in `.railway/railway.ts` preserves all three values on
`web-gateway` when applying the configuration.

Leave all three unset to disable delivery, hide the switch, and suppress
installation metadata. Partial or invalid configuration prevents startup. The
gateway uses the embedded API's validated configuration to enable install links,
the manifest, and the worker configuration. A separately hosted API does not
provide this signal, so install links and these two URLs stay disabled by default.

An intentional key rotation requires browsers to renew their subscriptions. The
service worker scope is `/app/{en,es}/` in single-origin mode and `/{en,es}/` on
the vault host in split mode.
Preserve the scoped manifest and worker routes and their revalidation headers.
On iPhone or iPad, add the site to the Home Screen and open that installation
before enabling notifications in the account menu's Notifications page.

A derived project can omit the three variables. To omit the feature from the
code as well, remove the push router and contracts from API composition and its
routes from the gateway allowlist. Remove the vault Notifications route and its
account menu link, the two browser initializers for `PushPreferences`, both
applications' `pushAssets` registration and asset entries, and the push icons,
locale units, test fixture setup, and test mappings. The demo's
system-notification copy uses the plain-text `pushNoticeTest` and
`pushNoticeActivity` units in the Angular locale catalogs.
Remove the shared push modules and the database schema and migration when
starting with a fresh database. For a database that already ran the migration,
use a follow-up migration to drop its triggers, functions and table.

## Vault recovery rollout

Apply the generated `vault_recovery_copies` migration before deploying the
gateway that serves 12-word recovery. The migration adds a table, a scoped
foreign key, a size check, and cleanup triggers. Old gateways can keep writing
membership on the expanded schema, and their revocations and vault deletions
still remove copies. Old gateways reject enrollment requests containing
`recoveryCopy`. Clients confirm a backup only after verifying the committed
approval and finding the stored copy in the roster. A tab still running the old
client may need a reload once the new roster includes recovery-copy availability.

The words stay on the vault origin. Recent authentication happens on the auth
host and returns through the allowlisted continuation. A vault without a copy
can still unlock with existing local custody and can save its first words after
unlocking. This release removes TXT recovery. Provider database backups and WAL
can retain deleted copies until their retention windows expire.

## Scheduled Vault maintenance

The one-shot entry is disabled by default. No environment runs it. To enable
it for a scheduler invocation, set `VAULT_MAINTENANCE_ENABLED=true` and provide
`DATABASE_URL`, `PRIVATE_S3_ENDPOINT`, `PRIVATE_S3_BUCKET`,
`PRIVATE_S3_ACCESS_KEY` and `PRIVATE_S3_SECRET_KEY`. Exit code 0 covers a disabled
invocation, a completed run, or a run that stops between batches at the
ten-minute deadline or after SIGTERM or SIGINT. Exit code 1 indicates invalid
configuration, a workspace failure, or a process failure during startup, the
run or shutdown. Other workspaces continue after a workspace failure. The
summary aggregates completed batch counts and workspace outcomes.

Every run starts from the beginning. The summary reports `completed: true`
when the run reaches the end of the workspace listing normally. Repeated
`completed: false` means later workspaces may not be reached and the schedule
or limits need review. Each workspace is limited to four batches of up to 100
rows per phase per run.
`workspacesWithRemainingWork` counts workspaces whose fourth batch still made
progress.

The proposal is a separate cron service on the same image running
`node dist/apps/web/api/maintenance.js` daily at 09:17 UTC. Thirty days is a
minimum age. Daily execution would remove eligible ciphertext within about a
day once a signed checkpoint covers it, subject to the batch limits. A one-shot
process holds database and storage credentials only during execution. The mail
worker and public gateway keep their current duties.

In eligible Vault scopes the existing maintenance also removes expired operation
receipts, expired challenges and abandoned uploads. Activation, provider backups
and WAL retention are separate decisions. To turn maintenance off, set
`VAULT_MAINTENANCE_ENABLED=false` or unset it for future invocations. Disabling
maintenance cannot restore removed ciphertext.

## Full data reset

The wipe inventory includes `vault_recovery_copies`.

**Irreversible. Owner only.** Schedule downtime and stop the gateway, workers,
deploy and migration jobs, and any other writers before applying the reset.
Run the two reset bundles (`reset-all-data.mjs` and `schema.cjs`) as a one-off
operator command from `/app` in the gateway container. Set `NODE_ENV=production`
and supply the gateway's resolved `DATABASE_URL`, `REALTIME_REDIS_URL`,
`PRIVATE_S3_ENDPOINT`, `PRIVATE_S3_BUCKET`, `PRIVATE_S3_ACCESS_KEY`, and
`PRIVATE_S3_SECRET_KEY` through the environment.

```sh
node reset-all-data.mjs
node reset-all-data.mjs --apply --confirm 'EXACT TOKEN FROM DRY RUN'
```

Review the table and row counts, Redis host, database and key count, and backup
bucket and object count before applying. The token binds the PostgreSQL and Redis
hosts and databases and the bucket name. Add `--skip-bucket` to both commands
to leave object storage untouched and omit its settings from the reset.

The script checks the database inventory against the Drizzle schema and refuses
unexpected or missing tables and out-of-scope cascades. It truncates the wipe
list and restarts identities in one transaction, preserving the schema,
`drizzle.__drizzle_migrations`, and `public.blog_posts`. It synchronously clears
the app's Redis database and deletes bucket objects under `vault-backups/` when
bucket handling is enabled. Users, including administrators, must register again.
The three stores commit separately. If a later stage fails, keep writers stopped,
address the failure, and repeat the dry run and confirmed apply.

## Observability

The owning executable initializes its allowlisted JSON logger and OpenTelemetry
providers. Span export starts when the private receiver configuration is complete.
Metric readers require an explicit owner and are independent of span export.
OpenTelemetry is not a database or telemetry query backend.

Platform-managed logs and tracing have independent capture policies. Application
filtering cannot sanitize separately generated platform telemetry. Do not enable
capture of raw request paths or untrusted client context outside the application's
approved allowlist.

### Collector configuration

Application spans can be exported to an authenticated OTLP/HTTP receiver. Keep
receiver endpoints, credentials, storage settings and administrative access in
private environment configuration. Provision and verify a receiver before
enabling export; do not expose collector or administration endpoints publicly.
Choose retention, capacity and persistence deliberately. TTL-based cleanup is
not an instantaneous disk-erasure guarantee.

The runtime uses provider-independent OTLP settings:

```text
OTEL_EXPORTER_OTLP_ENDPOINT=<private-receiver-base-url>
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_EXPORTER_OTLP_HEADERS=<receiver-authentication-header>
OTEL_METRICS_EXPORTER=none
OTEL_LOGS_EXPORTER=none
```

The three receiver settings activate application trace export together. With
all three absent or empty, the executable runs without a span exporter.
Partial or invalid settings fail startup with `observability_configuration_invalid`.
Use the existing private Jaeger service address under `railway.internal` or a
loopback address for local verification. The header must supply a single
`authorization` value using Basic or Bearer credentials, with spaces encoded
as `%20`. Trace-specific header overrides are unsupported. This exporter
does not enable Railway edge tracing or automatic resource attribution.

The exporter retains its bounded 512-span queue, batches of at most 128,
one-second schedule, 500 ms transport timeout and existing shutdown deadline.
Receiver failures do not block HTTP requests. An unsuccessful final flush can
still make shutdown exit unsuccessfully; export is best effort, not durable
application delivery. Explicit test exporters retain precedence.

The HTTP/job capture policy permits only the following fields. Browser errors use
the separate explicit allowlist under [Browser error reporting](#browser-error-reporting):

- Span names `http.request` and `job.execute`, random trace/span IDs, timing,
  kind and status code; no status messages, events, links or baggage.
- Attributes `operation`, controlled `outcome`, and validated numeric
  `http.response.status_code` for HTTP completions. Auth and vault operations use
  [the reviewed operation table](../libs/web/backend/shared/src/lib/observability/lib/http-operations.ts),
  matched through static Express route contracts before auth and request validation.
  Operation outcomes are `success` for completed responses below HTTP 400,
  `rejected` for completed 4xx responses, `cancelled` for client disconnects
  before the response finishes, and `error` for 5xx, server-side failures after
  headers are sent, or forced shutdowns. All HTTP request spans use `cancelled`
  for client disconnects and keep the name `http.request`.
- Resource fields from the existing service, version and environment allowlists,
  and the fixed `visomi-stack.operational` instrumentation scope.

Jaeger's Badger compatibility conversion may display the numeric HTTP status as
`http.status_code`; the application export uses `http.response.status_code`.

Client request IDs, `traceparent`, `tracestate`, baggage, and arbitrary resource
environment variables are ignored. Bodies, credentials, customer identifiers,
paths, queries, IPs, user agents and original exceptions are never exported.

### Verify locally

The container check starts the real pinned Jaeger image and the compiled gateway
with synthetic private markers. It checks receiver authentication, stored OTLP
attributes/resources/events/links, fresh IDs, shutdown flush, receiver outages,
persistence after restart and the configured TTL. It does not wait 48 hours to
test expiry. Run it through Nx, alongside the existing wire-level exporter tests:

```sh
pnpm nx run web-gateway:jaeger-check
CONTAINER_ENGINE=podman pnpm nx run web-gateway:jaeger-check
pnpm nx run web-backend-shared:test
```

Use the approved private access path from an authorized workstation to inspect
stored spans. Use application-generated trace IDs from allowlisted operational
logs. Do not publish collector access details, raw captures or credentials.

### Auth and vault health report

The auth and app surfaces send allowed events through their same-origin browser telemetry
intake with automatic reporting consent. A timing starts and ends under the same
grant. GPC or DNT disables capture. Intake uses the existing signed report token,
origin, payload-size and rate checks and rejects extra fields or unapproved values.
Each accepted event starts a fresh trace. Browser measurements use `duration_ms`
in whole milliseconds, capped at one hour.

| Span                   | Allowed attributes                                                                                                                                                                                               |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frontend.flow`        | `flow` is `signup`, `email_verify`, `signin_passkey`, `signin_password`, `signin_google`, `recovery`, `vault_pairing` or `vault_unlock`. `outcome` is `success`, `cancelled` or `error`. Includes `duration_ms`. |
| `frontend.vault.phase` | `phase`, `outcome` and `duration_ms`. Optional `temperature` is `warm` or `cold` where prepared state is known. Optional `prf_outputs` is `none`, `first` or `both`, only for `webauthn_result`.                 |
| `auth.session.lost`    | No custom span attributes. A consent-gated boolean in tab storage remembers authenticated state across reloads. Sign-in arrival consumes it, and explicit logout clears it.                                      |

Signup succeeds when account creation returns. Email verification is a separate
flow. Password and Google sign-in include a verification challenge when required.
In split mode, Google timing starts when its SDK returns a credential. Passkey autofill timing
starts after selection. Recovery completes when full access is restored or a
password reset is committed. Vault pairing succeeds on the recipient after key
installation. Vault unlock completes after the selected local open and its
required checks. Browser delivery is best effort during page exits and browser
dialogs that close without an SDK callback produce no event.

Browser telemetry is inactive on vault routes in single mode and absent from
the vault host in split mode. Historical vault phase events can appear in
reports.

From an authorized workstation, create an OpenSSH alias for the private Jaeger
service and keep a loopback-only tunnel running. The Railway CLI supports alias
generation and OpenSSH supports forwarding to the service's loopback listener.
[Railway SSH forwarding documentation](https://docs.railway.com/cli/ssh#forward-a-port-with-ssh--l)

```sh
railway ssh config --service jaeger --environment production --alias visomi-jaeger
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:16686:127.0.0.1:16686 visomi-jaeger
```

In a second terminal, run the report from the repository:

```sh
JAEGER_QUERY_URL=http://127.0.0.1:16686 pnpm telemetry:report --since 24h
```

The checked-in query listener relies on private network access. The collector's
htpasswd applies to OTLP ingestion. If the query URL goes through a Basic-auth
proxy, supply its settings in `JAEGER_QUERY_USERNAME` and
`JAEGER_QUERY_PASSWORD` using the operator's environment. A scheduled command
can use the same report with an authorized tunnel or a private in-network query
URL. The local smoke check verifies the query API with synthetic traces.

The report queries the Jaeger v3 HTTP API and counts stored gateway spans within the requested window, up to the
48-hour retention. It lists counts, failure rates, cancellations, public page
misses, and nearest-rank p50/p95 durations. Failure groups include the operation
or activity name, category, count, and an example trace ID. Server rejections and
errors and browser errors count as failures. Public page misses appear in the
**Not found** column and are excluded from the failure rate. Cancellations appear
separately and remain in the denominator. Session loss is an error signal without a duration. Missing rows
mean no matching stored events in the window. For an individual trace, open the
Jaeger UI through the same tunnel and search `http.request`, `frontend.flow`,
`frontend.vault.phase`, or `auth.session.lost` under `web-gateway`. Filter using
`operation`, `flow` or `phase` as applicable.

The authenticated app also offers a bounded dashboard and an instrumentation
example. See [owner observability setup](observability-dashboard.md).

### Disable export

In an authorized operational change, remove the three receiver settings together
to disable export, then verify application readiness. An earlier executable may
also require its retired tracing toggle when rolling back. Review any IaC plan
separately, including proposed variable deletions. Retain Jaeger storage for its
configured retention interval.

The worker uses the same private OTLP configuration as the gateway. See
[background jobs](background-jobs.md) for draining, concurrency, and Redis settings.

References: [Jaeger storage](https://www.jaegertracing.io/docs/2.22/storage/badger/),
[Collector Docker images](https://opentelemetry.io/docs/collector/install/docker/),
and [BullMQ production guidance](https://docs.bullmq.io/guide/going-to-production).

### Browser error reporting

The gateway and standalone Angular executable mount the browser error and
performance intake by default on the surfaces that enable telemetry. Intake uses each surface’s configured origin.
For the independent Angular executable, set `BROWSER_TELEMETRY_ORIGIN` to its
public origin. Automatic client capture and delivery require an active browser
opt-in. The privacy dialog lets a visitor send one selected sanitized report
while automatic sharing is off. Accepted reports use the same bounded server
export to the authenticated private OTLP receiver when it is configured.
Platform-managed telemetry must independently satisfy the capture policy.

The independent Angular Node executable owns its telemetry runtime and closes
it on SIGTERM/SIGINT.
`APP_VERSION` optionally supplies a bounded numeric service version; otherwise the
service version is `unknown`. Only the Node composition and executable can import backend telemetry;
Angular browser code uses the portable TypeScript capture library.

The gateway mounts the Angular composition with its existing telemetry runtime;
Angular does not initialize or close a second SDK. One browser intake accepts
both `web-app` and `web-site`, with separate asset allowlists and release
fingerprints. An asset from the other application is rejected. The gateway owns
the permit/correlation signing key, rate-limit store and shutdown for both.

Angular uses `provideBrowserGlobalErrorListeners()` and a custom `ErrorHandler`
that delegates to the `BrowserTelemetry` service. The browser entrypoint creates
one reporter, supplies it through dependency injection, and reuses it if bootstrap
fails. The same error object shares its pending report across those paths; shutdown
waits for that report. The service stops the reporter when Angular is destroyed.
No reporter is supplied during SSR. Raw diagnostics are printed only in browser
development builds; production browser reporting and SSR logs stay filtered.

Angular forwards both global errors and unhandled rejection reasons to the same
handler, so both use `unhandled_exception`; Astro's own listeners distinguish
`unhandled_rejection`. Source positions come from approved asset frames in the
error's stack, inspected locally without exporting the stack. Angular's native
handler does not forward the original `ErrorEvent` source fields when it already
has an error object. Expected and handled HTTP responses do not produce client reports. The intake
retains validation of the existing report and signed correlation contracts.

The browser POSTs individual reports to `/telemetry/errors`; it never receives
collector credentials. `/telemetry/config` supplies a short-lived reporting permit
and a public build asset allowlist with `Cache-Control: no-store`. POSTs require the
configured Origin, JSON content, a valid HMAC-signed permit and at most 2 KiB of
uncompressed input. Extra fields and arbitrary values are rejected with fixed
error codes. The process has a shared budget of 120 intake requests per minute,
including configuration reads; this deliberately avoids retaining IPs or browser
identifiers. Performance uses a separate fixed budget. Exhaustion drops telemetry
while normal application routes continue. The limiter reuses the installed
`express-rate-limit` memory store with fixed error/configuration and performance
keys; the owning executable closes that store during shutdown. This public
reporting endpoint is not proof of a human user or trustworthy error.

The approved `frontend.error` span has only:

- `operation=frontend.error`, `outcome=client_error` and the existing three resource fields.
- `frontend.application`: `web-site` or `web-app`.
- `frontend.error.code`: `unhandled_exception`, `unhandled_rejection`, `request_failed` or `startup_failed`.
- `frontend.error.kind`: `Error`, `TypeError`, `RangeError`, `ReferenceError`, `SyntaxError` or `unknown`.
- `frontend.screen`: `home`, `ui` or `unknown`; no raw route or history.
- An optional verified `code.asset` build fingerprint, `code.line` and `code.column`.
- `frontend.release`: the current approved asset-set fingerprint when a code location
  was verified, otherwise `unknown`. It is not a client-provided release value.

No raw error object, message, stack, URL, query, body, credential, cookie, IP,
user agent, customer identifier, baggage, event or exception is exported. Source
positions are accepted only when the asset exists in the executable's immutable
build and the position is inside that file. Third-party scripts and stale assets
produce unlocated reports rather than unverified code references. There is no
session replay, interaction tracking, persistent browser ID or external RUM SDK.

For explicitly observed API failures, `x-telemetry-context` carries a server-issued
HMAC-signed reference to that request's random trace/span IDs. The intake verifies
its signature, purpose and five-minute expiry before linking a browser error to
that backend trace. Invalid references are discarded and the browser error starts
a fresh root trace. Incoming `traceparent` remains ignored. Signing keys are random
and process-local: restarting or crossing replicas invalidates old references and
permits. Such reports may be dropped until the next permit refresh; there is no
shared key store or cross-replica delivery guarantee.

Angular and Astro production builds emit hidden source maps. The gateway and
Angular Node executable reject direct and percent-encoded `.map` requests before
static/SSR handling. Keep the matching build artifact privately while debugging;
rebuilding different source is not equivalent. Jaeger stores only code fingerprints
and positions, not the source maps or source contents. To resolve a location locally:

```sh
node tools/deployment/resolve-browser-error.mjs \
  --directory dist/apps/web/site/client \
  --asset <code.asset> --line <code.line> --column <code.column>
```

For Angular use `dist/apps/web/app/browser`. The command uses Node's built-in
source-map reader and prints the original source path and line/column. It does not
upload source maps or print source content. Keep source maps available only to
operators with access to the private build artifact; review source paths before
sharing resolved locations.

Verification includes portable reporter tests, Angular adapter tests, real browser
requests accepted by each executable and zero automatic requests without consent, denial of source-map HTTP access, intake
privacy/authentication/abuse tests, and the pinned Jaeger integration check. The
latter stores and inspects an accepted browser error linked to its backend request,
then also checks restart persistence and collector outages. Initial failures before
the reporting script starts and telemetry delivery after leaving a page remain
best effort. Error grouping and a dedicated error-tracking dashboard are outside
this initial implementation.

### Browser performance reporting

Astro and Angular share the same revocable browser choice for automatic error
and performance reporting. GPC and DNT take precedence. The performance module
loads only on a document that started with a valid grant, so accepting on an
open page does not read that page's buffered measurements. Revocation disconnects
the observers, clears their pending aggregates and prevents further sends.
Server diagnostics and export follow their own configuration. SSR does not
initialize browser observers.

Capture uses the pinned navigation timing instrument and disconnectable browser
performance observers. A synchronous allowlist
copies approved numbers before creating SDK records. Only CLS, FCP, INP, LCP,
TTFB, DOM interactive, DOM content loaded, load completion, and Angular route
transition durations are transmitted.
No URLs, query strings, metric IDs, client timestamps, DOM targets, attribution,
interaction history, exception details, or arbitrary SDK records are sent.
Timings are milliseconds, rounded to two decimals and capped at 300,000; CLS is
dimensionless, rounded to four decimals and capped at 10. All values must be finite
and nonnegative. Measurements use the document's initial screen category, including
route transition reports; no source/destination screen history is exported.

Angular observes its Router only after performance opt-in, measuring elapsed time
from `NavigationStart` to completion, cancellation or failure. Fixed metric names
`route_completed`, `route_cancelled` and `route_failed` encode the result, with
milliseconds as the only value. Initial navigation and skipped navigations are
excluded. Superseded/redirected attempts finish as cancellations; a new attempt is
measured separately. Only the current operation's numeric ID and start time are
held locally for matching; IDs, URLs, route names, parameters, fragments, router
snapshots, cancellation reasons and exceptions are never passed to the SDK or sent.
The adapter unsubscribes when Angular is destroyed and does not run on SSR. Timing
covers router guards, resolvers, loading and activation, not final browser paint.

The browser sends strict reports to `/telemetry/performance`, using the same
origin, permit, payload limit and credential/referrer omission as errors. Reports
contain only the fixed application, fixed screen and up to eleven unique named
measurements. The server independently rejects unknown fields, applications,
categories, duplicates and out-of-range values. Route measurements are accepted only
for Angular. Client trace context is not adopted.
A separate 12-attempt browser budget leaves the error budget intact. The server
also uses a separate fixed 120-request performance budget per minute, preserving
the existing 120-request error/configuration budget. Permit refresh, replica
limitations, no-retry behavior and best-effort unload delivery also apply to performance.

The approved `frontend.performance` span contains `operation=frontend.performance`,
`outcome=success`, `frontend.application`, `frontend.screen`, and numeric
`frontend.performance.<name>` attributes for the eleven fixed names `cls`, `fcp`,
`inp`, `lcp`, `ttfb`, `dom_interactive`, `dom_content_loaded`, `load`,
`route_completed`, `route_cancelled`, and `route_failed`. Its random
IDs are server-generated; its span duration measures ingestion, not browser work.
The numeric attributes hold the actual browser measurements. These spans use the
existing authenticated private OTLP tracing export and existing resource allowlist.
The server also records same-named histograms (`ms`, or `1` for CLS) with only
application and screen attributes for configured metric readers. No external
metric exporter or browser-facing collector is enabled.

FCP/TTFB/navigation measurements can arrive after load; INP needs an interaction,
and final Web Vitals may arrive on visibility change. Browser support varies.
The reporter stops SDK emission on destruction; underlying Web Vitals listeners
may remain installed due to the upstream library's lifecycle limits. Error capture
continues to use the existing custom path. See the
[browser library](../libs/web/shared/observability/README.md#browser-performance)
for the capture and lifecycle policy.

## Native sign-in

Set public gateway configuration `NATIVE_APPS` to a JSON array of apps. Leave it empty
or use `[]` to disable native sign-in. Invalid JSON or invalid registrations fail auth startup.

Each app needs a unique lowercase slug `id` (up to 32 characters), a display `name`,
and `returnUrls`. Use exact HTTPS URLs or reverse-domain schemes such as
`dev.visomi.stack:/auth/return`. To support a desktop listener on an ephemeral
port, register `http://127.0.0.1/auth/return`. Only the port can vary for this
entry. The port chosen by the app must match between authorization and exchange.
See [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.3).

For Android association, optionally supply `android.package` and `android.sha256`
(an array of colon-separated SHA-256 signing certificate fingerprints). For
Apple, optionally supply `apple.appId` as `TEAMID.bundle`. The gateway publishes
the applicable JSON documents under `/.well-known` on the split auth host or on
`SITE_ORIGIN` in single mode. These are also the auth passkey RP ID hosts in the
respective modes. Apple universal links cover only literal HTTPS return paths
registered on that origin. A separate HTTPS callback domain needs its own
association file. Configure the native app's link handlers for its return path.
[Android credential sharing](https://developers.google.com/identity/credential-sharing/set-up) ·
[Apple associated domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains)
