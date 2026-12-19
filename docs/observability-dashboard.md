# Owner observability dashboard

Open **Observability** from the authenticated workspace sidebar or mobile menu.
The route is `/app/en/admin/observability` in English and
`/app/es/admin/observability` in Spanish.

Choose **1 h**, **6 h**, **24 h** (the default), or **48 h**. The feature
filter scopes both sections. Selecting a feature enables the backend
operation drill-down. Each backend feature has volume, failure rate and
latency charts with a table of the 12 UTC buckets. A bucket includes its
start and ends at the next start. The final bucket includes the end of the
displayed window. Empty buckets have zero volume and no latency or rate reading.
Latency uses nearest-rank p50 and p95 in milliseconds. Failure rate divides
rejections and errors by returned operations, including cancellations.
Public page misses (`not_found` on `site.page`, `app.render`, `blog.index`,
`blog.article`, and `blog.feed`) still contribute to volume and latency.
The **Not found** column counts them per operation and per feature bucket.
They are excluded from both sides of the failure rate and from Recent
failures. A bucket or operation with only public page misses has no rate
reading. API 404s and server errors still count as failures.
Browser usage shows product events, measured flows, vault phases, and
session loss grouped by feature. The two sections use independent activity
counts. A single operation can produce both a server span and browser activity.

Jaeger searches for up to 100 traces per span name. Mail delivery attempts use
`job.execute` from the `worker` service and appear under **Mail** as
`mail.deliver`. Retries count as separate attempts within the original API trace. For each search that
reaches that depth, the API finds the oldest cutoff among the traces' latest
matching span starts. The common range begins at the next millisecond after
the latest search cutoff, excluding potential ties. The dashboard warns about
the limit and shows the resulting UTC range. Charts and totals use only that
range, with 12 buckets sized to fit it. If the cutoff leaves no interval, the
dashboard reports that and shows no aggregates.
The [command-line report](deployment.md#auth-and-vault-health-report) can
split full windows into smaller searches for a more complete auth and vault
count. The snapshot API returns up to 20 failure groups per section, newest
first. Each group combines an operation or activity name with its allowlisted
error category and includes the count, most recent UTC timestamp, and one
example trace ID from that occurrence. Older traces and browser activities
without a category use the controlled outcome label. The dashboard shows the
backend groups with localized labels. Look up an example trace ID in Jaeger
through the private SSH tunnel described there.

An unset query configuration shows **disabled**. A successful search with no
matches shows separate backend and browser empty states. Invalid upstream
configuration, timeouts, malformed responses and partial responses show
**query failed**. The API returns a fixed error state for upstream failures.

## Feature catalog and consent

| Feature         | Backend operations                                                             | Browser activity with consent                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api`           | API availability, OpenAPI, unmatched API requests                              |                                                                                                                                                                       |
| `app`           | Angular shell, SSR, and asset requests                                         | `app_opened` for home or foundations                                                                                                                                  |
| `auth`          | Session, password, passkey, Google, email, TOTP, recovery and device approval  | `auth_opened`, `signup`, `email_verify`, `signin_passkey`, `signin_password`, `signin_google`, `recovery`, and session loss                                           |
| `blog`          | Index and paginated listings, articles and RSS feed                            | `blog_opened`                                                                                                                                                         |
| `cloud`         | Cloud workspace, records, access and sharing                                   | `cloud_opened`                                                                                                                                                        |
| `mail`          | Authentication mail delivery attempts                                          |                                                                                                                                                                       |
| `observability` | Private snapshot and synthetic example, browser intake and visit endpoints     | `observability_opened`, `telemetry_example`                                                                                                                           |
| `realtime`      | Handshakes, session checks, subscriptions, notifications and standalone health | `realtime_connected` for session connections                                                                                                                          |
| `site`          | Website pages, assets and unmatched gateway requests                           | `site_opened` for home, architecture, docs or UI                                                                                                                      |
| `vault`         | Workspaces, keys and devices, pairing, sync, maintenance and access            | `vault_opened`, `vault_pairing`, `vault_unlock`, and the phases `click_to_webauthn`, `webauthn_result`, `code_exchange`, `approval_to_install`, `first_verified_sync` |

Backend capture works with browser diagnostics off. Mail attempts record the
reviewed operation, duration, and controlled outcome. HTTP routes and realtime
operations also record a derived feature and an allowlisted error category.
HTTP status is bounded. Error categories are `none`, `cancelled`, `invalid_request`,
`unauthenticated`, `forbidden`, `not_found`, `conflict`, `rate_limited`,
`rejected`, `unavailable`, and `internal`. The capture policy excludes account
and resource identifiers, hashes of identifiers, network metadata, raw URLs,
queries, credentials, bodies, storage values, and exception text.

Browser activity uses the existing automatic-sharing grant. It starts off,
honors GPC and DNT, and checks the same live grant at capture and delivery.
Withdrawal drops unsent activity and aborts pending delivery. Product events
carry only the catalog event name. Timed flows and phases carry a fixed
activity name, bounded milliseconds, and a controlled outcome. The server
derives the feature and creates independent spans with fresh random IDs.
The [Jaeger configuration](../.railway/jaeger.yaml) expires all stored spans
after **48 hours**. [PostgreSQL visit counters](visit-analytics.md) have their
own retention.

## Grant or revoke owner access

The owner signs up and verifies their email through the normal account flow.
Apply the versioned database migration through the usual release process. On
the application database, confirm the verified account ID, then run the update
using the ID from that result. The example values below are placeholders.

```sql
SELECT id
FROM auth_users
WHERE email = 'owner@example.test'
  AND email_verified_at IS NOT NULL;

UPDATE auth_users
SET role = 'admin'
WHERE id = '<verified-account-id>'::uuid
  AND email_verified_at IS NOT NULL
RETURNING id, role;
```

Confirm the update returned exactly one row. To revoke access, run the same
update with `SET role = 'user'`. The database defaults current and new accounts
to `user`. The API checks the persisted role on every request under a full,
verified session. The owner can reload the app to see the updated navigation.
The API returns 403 for an authenticated non-admin and the application route
returns 404. View and API responses use `Cache-Control: private, no-store`.

## Configure the private query connection

The [Railway IaC definition](../.railway/railway.ts) sets `JAEGER_QUERY_URL` on
the **gateway** service that hosts the API. Configure the query URL on any
standalone API executable that serves the dashboard.

| Variable                                         | Value                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JAEGER_QUERY_URL`                               | `http://${{jaeger.RAILWAY_PRIVATE_DOMAIN}}:16686` on Railway. Use the private query base URL, without an API suffix, credentials or query string. |
| `JAEGER_QUERY_USERNAME`, `JAEGER_QUERY_PASSWORD` | Set both only when the private query endpoint is behind a Basic-auth proxy. The checked-in listener uses private network access.                  |

Keep port 16686 on the private network. The separate authenticated
[OTLP ingestion configuration](deployment.md#collector-configuration) controls
what gets stored. The API uses Jaeger's v3 HTTP `GET /api/v3/traces` with six fixed
span-name searches scoped to `web-gateway`: `http.request`,
`realtime.operation`, `frontend.flow`, `frontend.usage`,
`frontend.vault.phase`, and `auth.session.lost`. Searches share a five-second
deadline and the API reads at most 2 MiB per response. The owner-only
`GET /api/admin/observability` endpoint accepts `window`, `feature`, and
`operation`. The operation requires its matching feature. The API validates
these inputs and applies feature and operation filters to the bounded sample.
[Jaeger 2.22 query API](https://jaegertracing.netlify.app/docs/2.22/architecture/apis/)

The API validates activity names, outcomes and error categories against
allowlists and validates trace and span IDs before aggregating. It sends
aggregate measurements and bounded failure groups. Private upstream attributes,
raw exceptions, account information, and collector URLs are excluded. The
dashboard renders data after browser startup, and its snapshot is excluded
from Angular's HTTP transfer cache.

## Instrument an operation end to end

The dashboard's **Run example** action calls a synthetic, read-only endpoint
with no inputs. The endpoint returns HTTP 204. It works with either browser
diagnostics preference and with Jaeger querying disabled.

1. **Name the server operation.** The API's [example route contract](../apps/web/api/src/observability/router.ts)
   uses `observability_example` as its static operation ID. Register
   `observability.example` in the [HTTP operation allowlist](../libs/web/backend/shared/src/lib/observability/lib/http-operations.ts).
   The [API operation matcher](../apps/web/api/src/app.ts) uses the static
   route contract before authentication. The operation prefix determines the feature.
   The HTTP middleware emits `http.request` with the fixed operation name,
   validated status, and outcome from the response lifecycle. A 204 is
   `success`, a 4xx is `rejected`, a 5xx is `error`, and an interrupted
   request can be `cancelled`.
2. **Name the browser flow.** Add `telemetry_example` to the shared
   [browser activity allowlist](../libs/web/shared/observability/src/lib/activity.ts).
   The [dashboard action](../apps/web/app/src/app/observability/dashboard/dashboard.ts)
   wraps the same-origin request with `measureFlow`. The wrapper preserves
   normal promise behavior and records the fixed flow, whole elapsed milliseconds,
   and a controlled outcome. The reporter checks the same live automatic
   diagnostics grant at capture and delivery. GPC and DNT take precedence.
3. **Keep the payload small and verify it.** Send technical names, timings, and
   outcomes only. The existing `/telemetry/activity` intake checks the origin,
   signed permit, budgets, and exact payload shape. It emits a fresh
   `frontend.flow` trace independent of the server request trace. In an
   authorized environment with trace export enabled, run the action with
   automatic diagnostics off and refresh after export. The operation should
   appear as `observability.example`. Enable automatic diagnostics, run the
   action again, and look for `telemetry_example` as well. Auth browser tests
   exercise this consent boundary using a synthetic query fixture.
