# Visomi Stack

Visomi Stack is a reusable application foundation for web products. It gives
recurring product decisions about identity, persistence, delivery, and operations
a common home. Product rules stay with the product. Nx and TypeScript organize
the workspace, with shared infrastructure and business capabilities kept in
separate boundaries.

## Capabilities

| Capability                                                                                                       | Status      | Documentation                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------- |
| Authentication with passkeys, password, Google, email codes, TOTP, backup codes, recovery, devices, and sessions | Built       | [API authentication](apps/web/api/README.md)                                                                        |
| Authorization middleware and injected policies                                                                   | Built       | [API authorization](apps/web/api/README.md#authentication-and-authorization-middleware)                             |
| Tenant, group, and resource authorization in persistence                                                         | Built       | [Persistence contracts](docs/architecture/contracts/persistence-server.md)                                          |
| Exact-host gateway routing for the public site, auth, app and vault                                              | Built       | [Runtime boundaries](docs/architecture.md#runtime-boundaries)                                                       |
| Vault-only Socket.IO session and vault watch with optional Redis transport                                       | Built       | [Runtime boundaries](docs/architecture.md#runtime-boundaries)                                                       |
| BullMQ queue and worker for authentication mail                                                                  | Built       | [Background jobs](docs/background-jobs.md)                                                                          |
| SaaS, zero-knowledge, and hybrid persistence policies                                                            | Provisional | [Persistence ADR](docs/architecture/adr/persistence-saas-zk-hybrid.md)                                              |
| Stack conformance for migrated and new repositories                                                              | Designed    | [Stack conformance ADR](docs/architecture/adr/stack-conformance.md)                                                 |
| Browser vault with vault-origin passkeys, PIN fallback and opaque sync                                           | Provisional | [Vault and Cloud examples](docs/persistence-examples.md)                                                            |
| Vault as a passkey sign-in gateway                                                                               | Documented  | [Vault passkey options](docs/architecture/adr/vault-passkey-options.md)                                             |
| Vault recovery with 12 words and a server-stored encrypted copy                                                  | Provisional | [Vault recovery](docs/persistence-examples.md#recovery-and-deletion-in-the-stack-example)                           |
| S3-compatible encrypted backup                                                                                   | Provisional | [Vault and Cloud examples](docs/persistence-examples.md)                                                            |
| Observability, Jaeger dashboard, and browser error reporting                                                     | Built       | [Dashboard](docs/observability-dashboard.md), [browser error reporting](docs/deployment.md#browser-error-reporting) |
| MJML authentication email templates                                                                              | Built       | [Shared backend mail](libs/backend/shared/README.md#email)                                                          |
| English and Spanish localization                                                                                 | Built       | [Web foundations](docs/web-foundations.md)                                                                          |
| Shared UI and component catalog                                                                                  | Built       | [UI catalog](docs/frontend-ui-catalog.md)                                                                           |
| Visit analytics with consent controls                                                                            | Built       | [Visit analytics](docs/visit-analytics.md)                                                                          |
| Localized blog and RSS                                                                                           | Built       | [Blog publishing](docs/blog-publishing.md)                                                                          |
| Affected E2E selection and coverage guard                                                                        | Built       | [Affected E2E specs](docs/development.md#affected-end-to-end-specs)                                                 |
| Railway infrastructure definitions                                                                               | Built       | [Deployment](docs/deployment.md)                                                                                    |
| Cloudflare malformed-path guard                                                                                  | Built       | [Edge guard](apps/web/edge/README.md)                                                                               |

Provisional means implemented and tested, pending [independent cryptographic review](docs/reviews/crypto-review-package.md).

## Local development

Use Node **24.15.0** from `.node-version` and pnpm **12.15.0** from
`package.json#devEngines.packageManager`. Nx is pinned to **24.1.1**.
Dependency versions and resolution are recorded in `package.json` and `pnpm-lock.yaml`.

From the repository root, with those tools available:

```sh
pnpm install --frozen-lockfile
NX_DAEMON=false pnpm nx run web-api:serve
# Or serve the gateway, which builds and mounts the compiled API:
pnpm nx serve web-gateway
```

For a new template checkout used with coding agents, follow the
[local agent tooling setup](docs/development.md#local-agent-tooling) after installing dependencies.

Use `pnpm ports` to find the checkout's `api` and `gateway` ports. The standalone
API responds at `/`. On the gateway port, open `stack.localhost/en/` for Astro,
`/app/en/auth/sign-in` for sign-in, `/app/en/home` for the account and Cloud
Example, or `/app/en/vault` for Vault Example. See
[Gateway development](docs/development.md#gateway-development) for split mode.
If ports are occupied, export `DEV_PORT_BASE` with the start of a free block.
See [checkout ports](docs/development.md#checkout-ports) for the accepted values.
`NODE_ENV` selects a controlled telemetry environment
label; logs are local JSON and no trace or metric exporter is configured by default.
Authentication requires PostgreSQL and explicit configuration; without it, auth routes
return 503 while the public site remains available. Set
`QUEUE_REDIS_URL` to enable [queued mail](docs/background-jobs.md) and
`REALTIME_REDIS_URL` to enable the Redis realtime transport. See the
[API guide](apps/web/api/README.md) for authentication setup.

For local containers, supply a high-entropy `SESSION_SECRET` of at least 32 bytes
and run `pnpm dev:compose up --build app` to start the gateway. The separate `database-init` service
waits for healthy PostgreSQL and applies checked-in migrations before `app` can
start. The API never migrates or seeds during startup. See
[container database initialization](docs/development.md#container-database-initialization)
for reruns and seed ownership.

For integrated live reload of the website, Angular application and API, run
`pnpm dev` on the host,
or `pnpm dev:compose -f compose.dev.yaml up -d --build` in containers.
Both modes use the compiled gateway and full browser reload after successful
builds. See [integrated live reload](docs/development.md#integrated-live-reload)
for environment settings, dependencies, port ownership and switching modes.

## Build and verification

- The API build emits `app.js`, `main.js`, shared chunks, and CommonJS package
  metadata under `dist/apps/web/api`. Preserve that complete output directory
  and provide its declared runtime dependencies when consuming it.
- The gateway emits ESM `app.js` and `main.js` under `dist/apps/web/gateway`.
  Keep the API output as its sibling directory; the gateway imports `../api/app.js`.
  Process integration tests verify that mount, authentication, shared
  telemetry and resource cleanup. It also imports `../site/server/entry.mjs` and
  serves its sibling `client` directory. The Angular auth, app and vault builds each expose a compiled SSR server under
  `dist/apps/web/<surface>/server`. The gateway serves each at its own host root, with `/en/` and `/es/` locale prefixes.
- API and gateway Playwright request suites use separate Compose projects.
  The gateway suite includes Redis, the worker, and an SMTP fixture for email codes.
  Run `pnpm nx e2e web-api` and `pnpm nx e2e web-gateway`.
- The container runtime selects `web-gateway` (default), `web-api`,
  `web-realtime`, or `worker` through `APP_NAME`. Compose also has a separate
  database initializer and optional Redis and MinIO services. MinIO can provide
  S3-compatible storage for local [vault backups](docs/persistence-examples.md).

## Documentation

- [API authentication and persistence](apps/web/api/README.md): schema, migrations, endpoints, ownership and verification.
- [Backend database infrastructure](libs/backend/db/README.md): database resources, schemas and explicit migration commands.
- [Shared backend infrastructure](libs/backend/shared/README.md): injection, mail and realtime utilities.
- [Public website](docs/website.md): page structure, content, design and local verification.
- [Web foundations](docs/web-foundations.md): styling, themes, localized UI, SSR and Express integration.
- [Architecture](docs/architecture.md): current structure, intended topology, and open decisions.
- [Development](docs/development.md): project discovery, verification, contribution conventions, and maintenance.
- [Deployment and telemetry](docs/deployment.md): build artifacts, CI checks, release verification, and capture policies.
- [Agent guidance](AGENTS.md): repository instructions for coding agents.
