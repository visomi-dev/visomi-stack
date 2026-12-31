# Development

Work from the current Visomi Stack repository root. The previous stack and Nive
are references; commands and completion claims from those repositories must be
checked against this workspace before reuse.

## Toolchain and project discovery

Use `.node-version` for Node, `package.json#devEngines` for runtime and package
manager requirements, `package.json` for declared dependencies, and `pnpm-lock.yaml`
for resolved versions. See the [README](../README.md#local-development) for setup.

Run Nx through pnpm. Inspect the resolved project configuration, including targets
inferred by plugins, before choosing commands:

```sh
NX_DAEMON=false pnpm nx show projects --json
NX_DAEMON=false pnpm nx show project web-api --json
```

The web applications are `web-api`, `web-gateway`, `web-app`, and `web-site`, with
supporting libraries and test projects listed by `nx show projects`. Use these
Nx project names rather than the legacy name `api` or directory names such as
`app` and `site`.
Template initialization, doctor and smoke scripts from the previous stack are not
available here. Check command help before using unfamiliar
flags. Agents should follow the Nx skill guidance in [AGENTS.md](../AGENTS.md).

Drizzle configuration lives at `libs/backend/db/drizzle.config.ts`, alongside
`src/`. Domain schemas and migrations live in
`libs/backend/db/src/lib/`. Use the database project's explicit
commands from the workspace root:

```sh
pnpm nx run backend-db:db-generate -- --name describe-schema-change
DATABASE_URL=postgresql://localhost/visomi_stack_dev pnpm nx run backend-db:db-migrate
```

The example database must be created separately. Do not use a developer database
for tests: the API integration and E2E suites create isolated PostgreSQL clusters
and apply this same shared migration history. Application imports and startup do
not run migrations. See the [API guide](../apps/web/api/README.md) for configuration
and resource ownership.

## Local agent tooling

Run these steps on each new checkout created from the stack template. Use the
Node and pnpm versions described above. Install the workspace dependencies with
`pnpm install --frozen-lockfile` and run the remaining commands from the repo root.

1. Make the Codegraph and Context7 CLIs available on the host's PATH. Skip the
   install if both commands are already available.

   ```sh
   pnpm add -g @colbymchenry/codegraph@1.6.2 ctx7@0.10.0
   ```

2. Build the source and Markdown indexes for this checkout. Codegraph reads
   `codegraph.json` and QMD reads `.qmd/index.yml`.

   ```sh
   CODEGRAPH_TELEMETRY=0 codegraph init --yes
   pnpm --config.ignore-scripts=true dlx @tobilu/qmd@2.8.3 update
   ```

   Use `CODEGRAPH_TELEMETRY=0 codegraph index` after changing Codegraph's coverage.
   Rerun QMD's `update` after Markdown changes. The generated indexes are local
   to each checkout and ignored by Git.

3. Open the repo root as a trusted Codex project and start a new session. Codex
   loads the local Nx, Angular CLI, Codegraph, and QMD MCP servers from
   `.codex/config.toml`. Run `codex mcp list` from the repo root to inspect the
   configuration. QMD uses lexical search over the `visomi-docs` collection.

The bundled `find-docs` skill uses `ctx7` for public third-party documentation.
Send only public technology names and questions to Context7. See
[AGENTS.md](../AGENTS.md#code-and-documentation-lookup) for the QMD MCP and CLI
search workflow.

## Gateway development

```sh
pnpm nx serve web-gateway
pnpm nx build web-gateway
```

Serving watches the gateway source and builds its application dependencies first.
The gateway mounts the compiled API at `/api`. Rebuild a mounted application
after changing its source, then restart the gateway to load the new artifact.

The gateway consumes compiled modules. Use `API_APP_PATH`, `SITE_APP_PATH` and
`APPLICATION_APP_PATH` to override them. Split mode also loads
`AUTH_APP_PATH` and `VAULT_APP_PATH`. Keep the compiled web outputs as siblings
under `dist/apps/web`.

On the public gateway port, open `http://stack.localhost:<port>/en/` for
Astro, `/app/en/auth/sign-in` for sign-in, `/app/en/home` for the account and
`/app/en/vault` for Vault Example. Use `es` for Spanish. An optional
`SITE_ORIGIN` overrides the default. Both RP IDs derive from its hostname.
Local HTTP uses the host-only `visomi.sid` cookie. If Google is configured,
the API redirect URI is `<SITE_ORIGIN>/api/auth/google/callback`. Both
`GOOGLE_AUTH_CLIENT_ID` and the server-only `GOOGLE_AUTH_CLIENT_SECRET`
are required to show the Google option.

For split mode, set all four origin variables on the same gateway port:

```sh
export SITE_ORIGIN="http://site.stack.localhost:<port>"
export AUTH_ORIGIN="http://auth.stack.localhost:<port>"
export APP_ORIGIN="http://app.stack.localhost:<port>"
export VAULT_ORIGIN="http://vault.stack.localhost:<port>"
```

Replace `<port>` with the selected listener's port. Auth opens at
`/en/sign-in`, the app at `/en/home`, and vault at `/en/` on their respective
origins. Optional `AUTH_RP_ID` and `VAULT_RP_ID` must match those hostnames.
The three surfaces use their own host-only cookies and browser-bound handoffs.
To return to single mode, unset the three surface origins and any split RP ID
overrides, then unset `SITE_ORIGIN` or set it to the intended single origin.
See the [deployment guide](deployment.md#switch-domain-modes) for HTTPS settings.

The container defaults to `web-gateway`. Set `APP_NAME=web-api` and provide
`AUTH_ORIGIN` and a matching `AUTH_RP_ID` to run the standalone API at its own
origin.

## Template formatting and editor linting

HTML, Angular templates and Astro use the Stack plugin's `workspace/template-sibling-newlines`
ESLint rule to separate sibling elements and control-flow blocks already written
on different lines. Inline text, comments and literal content in `pre`, `code`,
`textarea`, `script` and `style` retain their spacing. Prettier preserves the
inserted blank lines. `lint-staged` runs Prettier followed by ESLint fixes for both
HTML and Astro; the workspace editor settings enable formatting and ESLint fixes
on explicit save. Nx lint tasks enforce the same rule.

The editor selects the local ESLint configuration for each project. After shared
ESM lint configuration changes, use **ESLint: Restart ESLint Server** if diagnostics
still reflect an older configuration. `toSignal`, `signal` and `linkedSignal` belong
to the same Angular state group, before computed properties. Configuration tests
verify this ordering from both the workspace root and the application directory.
The shared ESLint plugin and its regression specs live in
`libs/tooling/nx-stack/src/eslint`. Run the specs with `pnpm nx run nx-stack:test`.
The root ESLint config also imports the workspace-specific `script-config.mjs`
from that directory.

## Stack conformance

Run `pnpm nx run nx-stack:stack-check` from the repository root. Use
`pnpm exec tsx libs/tooling/nx-stack/src/main.ts --json` for machine-readable
stdout, or pass `--sarif stack-results.sarif` to the Nx target. Regenerate the
schema with `pnpm nx run nx-stack:stack-schema` after editing its definition.
The [package README](../libs/tooling/nx-stack/README.md) documents the rules,
baseline, and exceptions. CI compares the baseline against the pull request
base commit. When that commit has no baseline, CI reports it and runs the full
conformance check.

The `web-gateway` deployable shares an image with the worker. Its HTTP probe
checks the gateway. The worker uses the same image with a different entrypoint.

## Release @visomi/stack

1. Bump `libs/tooling/nx-stack/package.json` and the spec version in
   `libs/tooling/nx-stack/src/spec/spec.ts` together. Update the repository's
   `stack.json` and the package README examples to match. Merge into `main`.
2. Dispatch [Release @visomi/stack](../.github/workflows/release-stack.yml) from
   `main`. The workflow checks and packs the package, then stages it on npm.
3. Approve the staged version with 2FA in Staged Packages on npmjs.com or with
   `npm stage approve <stage-id>`. Find the stage ID in the workflow log or with
   `npm stage list @visomi/stack`.
4. Dispatch the workflow again from `main`. It tags the commit named by the
   published npm provenance and attaches the npm tarball to the GitHub release.

### One-time setup for a package new to npm

This setup is complete for `@visomi/stack` (`0.1.0` is public). Only the trusted
publisher check in step 3 remains.

1. Create the GitHub Actions environment `npm` and limit deployment to `main`.
2. Build the first version's tarball with `pnpm nx run nx-stack:pack`. From a
   terminal signed in to npm with npm CLI 11.15.0 or later, stage the tarball and
   **approve the stage with 2FA**. Run npm from the package directory, since the
   workspace root requires pnpm. Use the package version for `<version>`.

   ```sh
   cd libs/tooling/nx-stack
   npm stage publish '../../../dist/libs/tooling/nx-stack-release/visomi-stack-<version>.tgz' --access public
   npm stage list @visomi/stack
   npm stage approve <stage-id>
   ```

   [npm staged publishing](https://docs.npmjs.com/staged-publishing/)

   Approval creates the package on npm. This first version has no npm
   provenance, so `release-stack.yml` cannot tag it or create its GitHub release.
   The `github-release` job fails if you dispatch the workflow while this
   version is current.

3. The package must exist on npm before you can add a trusted publisher. Open
   the package's **Settings → Trusted publishing** on npmjs.com and add a
   GitHub Actions trusted publisher. Set the owner to `visomi-dev`, repository
   to `visomi-stack`, workflow to `release-stack.yml`, and environment to `npm`.
   These fields are case-sensitive and fixed once saved. `npm stage publish` is
   always allowed. Leave `npm publish` unchecked.
   [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/)

   You can also add the trusted publisher from the package directory with npm
   11.15.0 or later and 2FA. [npm trust CLI](https://docs.npmjs.com/cli/v11/commands/npm-trust/)

   ```sh
   npm trust github @visomi/stack --file release-stack.yml --repo visomi-dev/visomi-stack --env npm --allow-stage-publish
   ```

   With npm 11.15.0 or later, run `npm trust list @visomi/stack`. It must show
   repository `visomi-dev/visomi-stack`, file `release-stack.yml`, environment
   `npm`, and stage publish permission.

4. Bump to the next patch and follow the release steps above. Approve the
   workflow's staged version within two days of adding the trusted publisher.
   The configuration expires if its first successful publish takes longer.

## Checkout ports

Run `pnpm ports` from this checkout to print the resolved base, service ports and
Compose project name. Use `pnpm --silent ports <service>` to print a single port.
For example, the integrated dev server is at
`http://stack.localhost:$(pnpm --silent ports dev)` and the auth E2E
sign-in origin is `http://auth.stack.localhost:$(pnpm --silent ports e2eAuth)`.

The resolver hashes the real workspace root into one of 560 blocks of 32 ports.
Automatic bases run from 12000 through 29888. The offsets are:

| Offsets | Service names in order                                                             |
| ------- | ---------------------------------------------------------------------------------- |
| 0–6     | `dev`, `site`, `app`, `preview`, `api`, `gateway`, `realtime`                      |
| 7–10    | `postgres`, `redis`, `minio`, `minioConsole`                                       |
| 11–17   | `e2eApp`, `e2eAppGateway`, `e2eAuth`, `e2eApi`, `e2eGateway`, `e2eSite`, `browser` |

If a port is occupied or two working directories hash to the same block, export
`DEV_PORT_BASE` with the start of a free block in one checkout. Numeric bases
from 1024 through 65504 are accepted. Keep the override in the same shell for
the port command, server, Compose and test launches:

```sh
export DEV_PORT_BASE=31000
pnpm ports
pnpm nx e2e web-app-e2e --configuration=auth --skip-nx-cache
```

Hosted CI sets `DEV_PORT_BASE=legacy` explicitly. That preserves the
existing application E2E ports (4202–4204, 3307, 3317 and 3320) and browser port 9300. Per-run fixtures such as test PostgreSQL, SeaweedFS, SMTP and OTLP use
dynamically assigned loopback ports. In auth E2E, use the split `*.stack.localhost` hosts on the checkout's auth test port. The CI remote browser resolves those names to loopback.

On viserver, use `pnpm dev:compose` for rootless Podman Compose. Its project
name is derived from the checkout path independently of the base. Each checkout
owns its network and named volumes, and published ports bind to loopback. The
existing `visomi-local` volumes are separate from the new checkout volumes.
Disposable test projects keep their own per-run names and volumes.
To use the checkout defaults, clear fixed port, database and origin overrides in
`.env` and the shell. Keep deliberate overrides aligned with the listener and
database.

For Nive, copy the shared resolver and its port/Compose launchers to the same
paths, wire its dev targets and Playwright configs to the matching service names,
and pass the resolved publish ports and origin to its Compose files. Use relative
test URLs or the configured origin for browser contexts and auth headers. Use
the same offset ordering and explicit CI setting. Nive's real checkout path then
selects its own default block and Compose project. Assign a numeric override to
either checkout if their blocks collide.

## Integrated live reload

The `pnpm dev` launcher serves the same website, Angular SSR application and
API together on the port printed by `pnpm --silent ports dev`. It uses one source-watching supervisor,
short-lived Nx builds with a concurrency of one, and a compiled gateway child
process. Angular and Astro watch servers and the Nx daemon are not started by
the supervisor. The direct launcher also avoids a long-running Nx task retaining
build output in memory. The optional `web-gateway:dev` target runs the same
supervisor under Nx. Nx's cache reuses unaffected builds. This is full browser reload,
not component HMR; both English and Spanish production-localized outputs are
built so the mounted runtime remains the same as the container runtime.

The supervisor owns the public port and injects an external, same-origin reload
client into HTML. The compiled gateway listens on a private loopback port, owns
authentication and SSR session context, and receives the original cookies and
Host header. The development client uses a local event stream, without external
telemetry. Production startup does not include this proxy or reload client.

While rebuilding, the public server returns a temporary 503 building page. It
uses the shared UI recipes, Tailwind theme and locally served fonts, with
English/Spanish copy and the saved or system light/dark preference. Its HTML and
CSS are prepared once at supervisor startup in a short-lived compiler process;
they require neither application build output nor additional watchers. Restart
the supervisor after editing this screen or its shared design recipes.

The supervisor starts a new gateway and reloads connected browsers only after a successful
build and API readiness check. Compilation or startup failures remain visible in
the terminal; editing a source file retries the build. Changes arriving during a
build are batched for the next build. Stopping the supervisor closes its source
watchers, event streams, build process group, and gateway.

### Gateway on the host

Use Node and pnpm from this workspace. Keep a private root `.env` with a unique
`SESSION_SECRET`; `.env.example` documents the local defaults. The supervisor
loads `.env` without overriding existing process variables. It defaults the
database connection to the published local PostgreSQL port and the credentials
used by Compose; set `DATABASE_URL` explicitly for a native or different database.
An explicitly empty `DATABASE_URL` allows a preview with authentication disabled.

If a Compose application is running, stop it to release the public port. Start
only dependencies and apply migrations when needed:

```sh
pnpm dev:compose stop app
pnpm dev:compose up -d postgres redis minio minio-init
pnpm dev:compose run --rm database-init
pnpm dev
```

If the checkout database is already running and migrated, run `pnpm dev` directly.
Stop development with Ctrl+C. Use the `serve` targets and their matching service
ports when working on one application.

### Gateway inside Podman

Stop a host development process first, then use the explicit development overlay:

```sh
pnpm dev:compose -f compose.dev.yaml up -d --build
pnpm dev:compose -f compose.dev.yaml logs -f app
```

The same supervisor runs inside the development image. The checkout is
bind-mounted as a directory, including atomic editor saves, while `node_modules`,
compiled output, temporary files and Nx workspace data use separate development
volumes inside the container. Host edits trigger a build, gateway restart and
browser reload without rebuilding the image. The
application's database URL continues to use container DNS `postgres:5432`.

Use one gateway development mode per checkout at a time and release its public
port before switching. Source, templates, styles, public assets, project
configuration and shared library changes
are watched; generated outputs, dependencies, tests and private environment files
are excluded. Restart the supervisor after changing `.env`, the supervisor itself,
or adding a new project/source subtree. After changing dependencies, run
`pnpm install --frozen-lockfile` on the host, or update the isolated container
dependencies with
`pnpm dev:compose -f compose.dev.yaml run --rm --no-deps app pnpm install --frozen-lockfile`
and restart the development service. The development volumes are disposable
build state and are separate from the PostgreSQL and MinIO data volumes.

To return to the ordinary container runtime:

```sh
pnpm dev:compose up -d --build app
```

The source-watching setup reduces persistent compiler processes; it does not cap
the memory needed for a build. Measure actual memory use before setting limits.
Check the development controller with `pnpm nx run web-gateway:development-check`.

## Container database initialization

The Dockerfile has separate `database-init` and `runtime` targets. The former
includes the migration entrypoint and shared database migrations; the latter runs
the selected compiled application with production dependencies. Neither image runs
migrations at build time. The API entrypoint does not run migrations or seeds.

Provide a high-entropy `SESSION_SECRET` of at least 32 bytes in your environment,
or in a root `.env` file (ignored by Git). Keep that file private, for example
with `chmod 600 .env`. Then run:

```sh
pnpm dev:compose up --build app
```

Compose starts PostgreSQL, waits for its health check, then runs the one-shot
`database-init` service. It executes `node libs/backend/db/tools/migrate.mjs` and
exits. `app` requires `service_completed_successfully`; a failed migration blocks
its startup. The gateway can use Redis for realtime or queued mail, and MinIO
can serve local vault backups. See [background jobs](background-jobs.md) for
the optional worker profile.

Use a Compose provider with support for these dependency conditions. `podman-compose`
providers, including 1.6.0, can fail to start the application after the one-shot
dependency exits because of their native container dependency graph. Docker Compose
v2 can use the host's Podman API socket instead; this is a local provider limitation,
not a reason to move initialization into the API.

With the rootless Podman socket and Docker Compose v2 available, select it
as the provider:

```sh
PODMAN_COMPOSE_PROVIDER="$(command -v docker-compose)" pnpm dev:compose up -d --build app
```

To persist the selection, set `compose_providers` under `[engine]` in
`~/.config/containers/containers.conf`. Check `podman compose version` to verify
the active provider.

Both services use the same database URL, with container DNS `postgres:5432`.
The default URL is composed from the same `POSTGRES_USER`, `POSTGRES_PASSWORD`
and `POSTGRES_DB` values as PostgreSQL. Set `APP_DATABASE_URL` when credentials
need URL encoding or when using a different connection target. Both services
receive the same URL. Podman Compose 1.3 does not interpolate nested or empty defaults correctly and
its `port` command fails for dynamically allocated host ports. Use Docker Compose
v2 or Podman Compose 1.6.0 for the isolated test fixtures. To install the latter
for the current user without replacing distribution packages:

```sh
uv tool install podman-compose==1.6.0
podman-compose --version
```

Ensure `~/.local/bin` precedes `/usr/bin` in `PATH`. This updates the Compose
provider independently of the Podman engine; it does not upgrade the engine or
restart unrelated containers.

The Compose launcher defaults to `http://stack.localhost` on the resolved
`dev` port, or `APP_PORT` when set. The local container runs in development
mode. Use the [gateway origin configuration](#gateway-development) for
split mode.

Migration generation stays a development action through `backend-db:db-generate`;
the initializer only applies the versioned SQL already in the image. There are no
required seeds for the current authentication schema: users are created only
after successful passkey registration. No default identities, credentials or test
fixtures are inserted. If a capability later needs reference data, its idempotent
seed belongs in this explicit initialization workflow after migrations, with a
failure preventing application startup.

To apply pending migrations explicitly against an existing local database:

```sh
pnpm dev:compose build database-init
pnpm dev:compose run --rm database-init
```

Migration history makes successful reruns safe. Restarting the API alone does not
apply new migrations; rebuilding the initializer and running it is an explicit
step when schema changes. Coordinate schema changes with existing application
instances: the startup dependency does not stop an already running API. Do not
delete volumes to rerun initialization or point test runs at developer data.

## Compose-backed tests

`pnpm nx e2e web-api` and `pnpm nx e2e web-gateway` build and run the selected
compiled application through `compose.yaml` plus `compose.test.yaml`. Playwright
and its optional `--ui` stay on the host. Test PostgreSQL uses the same image as
local Compose, with an independent project, volume, credentials and random
loopback database port for each run. These disposable databases use asynchronous
commit to avoid waiting on host disk flushes in every test transaction. Native
PostgreSQL and Redis are unnecessary.
The gateway request suite starts Redis and the worker, whose SMTP fixture supplies
authentication codes. The API request suite uses direct SMTP. The Vault object
backup API and authenticated browser fixtures start a dedicated SeaweedFS service
in their disposable Compose project.

The auth Playwright fixture enables `E2E_TELEMETRY_ISOLATION` on its loopback
gateway with `NODE_ENV=test`. It assigns a fresh synthetic telemetry scope to
each test's browser context. Tabs in that context share the normal intake
budgets, and parallel tests and repeats have independent counters. The scope
is used only as part of the in-memory limiter key.

Tests default to `podman compose` locally. Use `PODMAN_COMPOSE_PROVIDER` to choose
its provider. Hosted CI sets `TEST_COMPOSE_CLI=docker`. The E2E wrapper explicitly
builds both required images. The app image packages the artifacts Nx built on the
host. The wrapper waits for the one-shot initializer to exit successfully before
starting the app, including with providers that mishandle
`service_completed_successfully`. The application and initializer images reuse one
tag per checkout and app. Teardown removes the project's containers, network and
volumes. The E2E wrapper prunes dangling fixture images after tearing down a run
that attempted a build. Local telemetry is retained. SIGINT and
SIGTERM trigger teardown when the fixture process can handle the signal.

Fixture startup also sweeps abandoned projects. A locally recorded owner that has
exited can be cleaned immediately. For older projects without a live owner, the
default cutoff is six hours. Export a positive `TEST_STALE_HOURS` to change it. Run
`pnpm test:prune` to remove stopped leftovers, legacy per-run images and dangling
fixture images. Add `--force` to include running test projects with no live owner. See the
[E2E guide](../apps/web/api/e2e/README.md) for browser setup on Arch and fixture boundaries.

## Verification

Choose checks relevant to the change and report the command, result, and any
remaining limitation. Focused checks for the API boundary and shared infrastructure are:

```sh
NX_DAEMON=false pnpm nx run-many -t lint typecheck typecheck-tests test build -p web-api web-gateway web-backend-shared backend-shared dev-testing
pnpm nx e2e web-api
pnpm nx e2e web-gateway
```

Every project's Vitest suite collects V8 coverage by default and requires 100%
statements, branches, functions and lines **per source file**. Each project includes
`src/**/*.ts`, including the exported helpers in the development testing library.
Modules not imported by tests are included; only test files
and type declarations are excluded. Reports are written to `coverage/<project-root>`
as HTML, JSON and LCOV. Unit and integration tests contribute to this source
coverage. Playwright E2E checks and compiled child processes verify their real
boundaries separately and do not contribute source coverage to these reports.
SQL migrations are verified against isolated PostgreSQL, not instrumented by V8.
`test-ci` delegates to the complete project `test` target, including its build
dependencies. Individual Nx test atoms are disabled: a single spec cannot satisfy
the project-wide include pattern and per-file coverage gate on its own.

`web-api:test` depends on its build so the import and startup tests exercise the
actual emitted application. These tests cover side-effect-free CommonJS imports
under an ESM parent and standalone startup/shutdown. Colocated shared unit tests verify policy, runtime lifecycle, context isolation,
job correlation, and adapter completion ownership. API integration tests exercise
real HTTP listeners and local in-memory OpenTelemetry sinks. Playwright request
tests run the compiled API in Compose and inspect telemetry exported to isolated local
files, including delivery during standalone shutdown. See the
[observability test guide](../apps/web/api/e2e/README.md) for suite ownership and commands.
Gateway colocated units cover composition, compiled-module validation and startup
ownership. Its `tests/integration/compiled.integration.spec.ts` starts the compiled
ESM executable, imports the sibling API, and verifies real HTTP, PostgreSQL-backed
passkey sessions, single telemetry completion and owned-pool cleanup. It reuses
runner-independent helpers from `@visomi-stack/dev-testing`; no production API source is imported. Its isolated
cluster and temporary files live under `tmp/api-e2e/gateway-*` and are removed
afterward. These are Vitest process integration checks. Both projects also own
Playwright request suites in their existing `e2e/` directories. The gateway suite
runs the compiled gateway in Compose, mounts the compiled API, and verifies
authentication/errors, Helmet, correlation and privacy through local file exports.
Each project owns its Playwright fixture composition in `e2e/fixtures/http.ts`
and its Compose app selection, authentication database access and minimal telemetry
preload in `e2e/support/`. These files live under `apps/web/api/` or
`apps/web/gateway/`; neither project imports the other project's test files.
Shared support lives in `libs/development/testing`, an internal source library
exposed as `@visomi-stack/dev-testing`. Its `/playwright` entry exports the shared
telemetry fixture, Compose server lifecycle and teardown; `/telemetry` exports the reader and local exporters;
`/postgres` exports the owned-cluster helpers. The root entry exports PostgreSQL
and software-authenticator helpers without loading Playwright. Exported library
implementation lives in `src/lib/`, with Playwright-specific helpers grouped in
`src/lib/playwright/`. Each application wrapper explicitly selects its own target;
the shared Compose support maps that selection to the test build and loopback port.
Unit tests stay beside each helper and run through `dev-testing:test`, with the
same 100% per-file coverage gate over `src/`. Nx detects the
library dependencies for affected checks; production code cannot import it.
No separate unit-test directory or additional Nx project is introduced.
The gateway suite verifies queued authentication mail using synthetic SMTP. External collectors and deployment have separate checks.

For Markdown-only changes, check the touched files and review the diff:

```sh
pnpm exec prettier --check README.md docs/architecture.md docs/development.md
git diff --check
```

When API behavior changes, verify the relevant HTTP behavior. When UI work begins,
verify keyboard access, labels, focus, and responsive states alongside the affected
behavior. Distinguish local fixtures from real infrastructure and provider testing;
historical or unrelated results do not establish current coverage.

## Contribution conventions

- Keep changes small and reviewable. Discuss consequential choices before implementation.
- Write documentation, code, and comments in English. Update documentation when behavior changes.
- Keep feature logic close to its owner. Introduce shared abstractions when there is a concrete need.
- Follow Screaming Architecture with DDD: name feature folders for business domains
  and capabilities, keep domain boundaries explicit, and reserve shared for cross-cutting
  infrastructure. Add aggregates, repositories, interfaces, or layers only when justified.
- Follow the current formatter, linter, and compiler configuration. Propose policy changes explicitly;
  the root TypeScript configuration currently has `strict: false`.
- Prefer focused checks over broad suites unrelated to the change. Document skipped verification.
- Use Conventional Commit messages, enforced by Commitlint.

The Husky pre-commit hook runs lint-staged, which formats staged files and lints
staged code. The commit-message hook runs Commitlint.

Pre-push runs affected lint and typecheck in both modes. Stack uses the
default `"checks": "github"` from `stack.json`. In this mode, the hook runs
those two checks for every pushed ref except deletions, and GitHub runs
builds, unit and integration tests, E2E, and the remaining checks. On pushes
to main, GitHub runs Nx targets for affected projects and selects E2E specs
against the last successful main push. If CI finds no previous successful
main push, it runs all E2E specs.
Manual CI runs cover all projects and E2E specs. Locally, run the minimum
focused tests for your change and fix any lint or typecheck findings.

Projects that set `"checks": "local"` use the hook to verify each ref whose
commit is being published for the first time. The hook skips deletions and
commits already on a remote. Check out the commit being pushed and keep the
working tree clean, including untracked files. In both modes, the hook uses
the remote SHA as the base, or the merge base with `origin/main` for new refs
and when the remote SHA is unavailable locally.

The hook runs `sh tools/checks/verify.sh local` with `NX_BASE` and `NX_HEAD`
set for the ref. It checks Stack conformance and E2E impact before builds,
then runs the shared static and test stages, verifies the Stack package,
and runs selected E2E and container checks. Local mode uses the same affected
E2E selection as pull request CI. The extra repeated runs for changed auth
specs run only in pull request CI. Jaeger checks run when container checks
are selected. A failed check blocks the push.

The hooks use the Node version in `.node-version` when fnm is available. Otherwise
they use the Node and pnpm available on `PATH`. The API owns its Playwright E2E
configuration and directory; no separate E2E project is needed.

### Native app checks

From the workspace root, run `pnpm nx run <platform>-app:<target>` for
`linux`, `android`, `apple` or `windows`. Each app provides `lint`, `typecheck`,
`test` and `build`. GitHub CI runs the native builds and tests with their
platform toolchains.

- `pnpm nx run linux-app-e2e:e2e` builds the app and checks its window and
  title on AT-SPI in a headless Labwc session. It requires Qt 6 with Wayland
  and Kirigami. The Linux unit tests only require Go.
- `pnpm nx run android-app-e2e:e2e` runs the sibling Gradle test module on
  a running Android emulator. Use `pnpm nx run android-app-e2e:<target>` with
  `lint` or `typecheck` to check that module. The Android checks use Java 17, Android SDK
  platform 35 and build tools 35.0.0. The app requires a 64-bit Android device
  or emulator (`arm64-v8a` or `x86_64`). GitHub provisions Gradle 8.13 with
  `setup-gradle`. The wrapper properties record the distribution checksum
  for when the wrapper JAR is available. The debug auth origin defaults to
  `http://127.0.0.1:4206`. Override it with `-PandroidDebugOrigin` or
  `ORG_GRADLE_PROJECT_androidDebugOrigin`. Release builds require
  `-PandroidReleaseOrigin=https://…`. Register app ID `android` and
  `dev.visomi.stack:/auth/return` on the auth gateway for the chosen origin.
  The Android CI job builds the gateway first. With a running emulator with
  Chrome, a built gateway and Playwright Chromium, use
  `TSX_TSCONFIG_PATH=apps/web/app-e2e/tsconfig.json node --import tsx apps/web/app-e2e/auth/support/android-session.ts`
  to run the isolated gateway/mailbox and emulator tests. The script forwards
  loopback ports with `adb reverse` and cleans up its fixtures.
- `pnpm nx run apple-app-e2e:e2e` runs XCUITest on macOS and the iPhone 17
  simulator. CI uses Xcode 26.5, the iOS 26.5 simulator, toolchain swift-format,
  and SwiftLint 0.63.2. Xcode uses ad hoc signing on macOS and disables signing
  for the simulator. The app's Swift Testing suite runs on macOS.
- `pnpm nx run windows-app-e2e:e2e` publishes the unpackaged x64 app and
  checks its window and title in an interactive Windows desktop using FlaUI
  and UIA3. The SDK is pinned in `apps/windows/global.json`. The class library
  and unit tests also build and run with plain .NET on other systems.

Pre-push runs affected native lint and type checks. If the required toolchain
or operating system is unavailable outside CI, those targets warn and pass
uncached. CI requires the toolchains, and native builds, unit tests and E2E
fail when their prerequisites are absent.

Pull request CI uses the affected Nx graph and each project's `platform:*` tag
to select native jobs. Keep platform-specific CI inputs inside the app or E2E project.
Pull requests that edit `ci.yml` or the native selector run every configured
native platform. Changes to the published OpenAPI contract select the native
client generation job on pull requests.
Manual `workflow_dispatch` runs on `main` still select every native check. Only
those runs can refresh the shared Linux app Go, Android Gradle, and Windows app
NuGet caches on `main`.

#### Android vault passkey phone setup

Configure the `android-release` GitHub environment with `ANDROID_SIGNING_KEYSTORE`
(a base64-encoded PKCS12 keystore with the alias `visomi-stack`) and
`ANDROID_SIGNING_PASSWORD` (the shared keystore and key password). Keep the same
signing key across versions so Android accepts updates and the passkey association
stays valid.

Manually run [Signed Android APK](../.github/workflows/android-signed-apk.yml) from
`main`. Download `visomi-stack-android.apk` from the `visomi-stack-android` artifact
and install it on the phone. Use the signing certificate SHA-256 fingerprint from
the workflow summary for the gateway configuration below.

Merge this entry into the gateway's [native apps configuration](deployment.md#native-sign-in):

```json
[
  {
    "id": "android",
    "name": "Visomi Stack for Android",
    "returnUrls": ["dev.visomi.stack:/auth/return"],
    "android": {
      "package": "dev.visomi.stack",
      "sha256": ["<colon-separated-SHA-256-fingerprint>"]
    }
  }
]
```

The vault RP ID is `stack.visomi.dev`. Its Digital Asset Links document
must associate the package and signing certificate. Configure
`AUTH_ANDROID_PASSKEY_ORIGINS=android:apk-key-hash:<base64url-certificate-sha256>`
for server-verified Android **vault and account passkeys**. Follow the
[origin conversion in deployment.md](deployment.md#switch-domain-modes).
Test with a phone provider that implements WebAuthn PRF.

## Configuration and data hygiene

The current API uses `HOST` and `PORT` from its process environment for networking;
standalone startup validates the port. `NODE_ENV` maps to the controlled labels
`development`, `test`, `production`, or `unknown` for telemetry. It does not load `.env`. PostgreSQL authentication requires `DATABASE_URL` and `SESSION_SECRET`. The
standalone API also requires `AUTH_ORIGIN` and `AUTH_RP_ID`; the gateway derives
its auth configuration from the selected domain mode. Migration and trust-proxy
settings are explicit. See the [API guide](../apps/web/api/README.md) for configuration and isolated tests.
Container configuration describes additional variables for integrations that
have not been implemented.

Keep credentials, private environment values, customer data, and reference-project
resource identifiers out of source, documentation, examples, logs, and reports.
The current `.gitignore` does not exclude `.env` files; check ignore rules and
staged paths before creating any private configuration. Public metadata must
contain only values safe to expose to a browser.

When an integration is added, document only its implemented configuration: variable
names, purpose, defaults, validation, and public/private boundary. Use synthetic
examples and report diagnostic field names or safe error codes instead of values.

Use the shared telemetry facade rather than raw logger objects or SDK spans in
feature code. Add operational names and fields deliberately to its allowlist;
never pass request objects, payloads, raw errors, or customer identifiers to a sink.
Keep a job's technical context separate from its payload. External trace context
and baggage are untrusted and are not accepted at the public HTTP boundary.
See [observability ownership and privacy](architecture.md#observability-ownership-and-privacy)
for the current contract and exporter limitations.

## Maintenance

Update Node and pnpm declarations, container references, and any hook or CI references
together. Keep Nx packages compatible and aligned. Review dependency and lockfile
changes as part of the same change; do not regenerate the lockfile merely to make
an installation error disappear.

Validate a frozen install and relevant targets after tooling changes. Container
build and deployment verification remain separate from running the local API.

When persistence and release workflows are introduced, preserve applied migration
history, make environment changes explicit, and verify backup restoration before
relying on it. Initializer reruns, key rotation, destructive database operations,
and deployment are not implicit maintenance steps.

## Web foundations

See [Web foundations](web-foundations.md) for the independent Angular SSR app,
Astro development server, compiled Astro/Express composition, themes and UI checks.

## Authentication frontend

The gateway selects the auth, app or vault Angular build by host. Use `/en/foundations` or `/es/foundations` on the app host for the UI examples.
Full auth runs through the gateway with its existing PostgreSQL, SMTP, origin and
session configuration; the standalone Angular executable does not own those resources.

Run the browser suite with an owned synthetic database and mailbox:

```sh
pnpm nx e2e web-app-e2e --configuration=auth
```

It includes Chromium virtual passkeys and password/recovery workflows in Firefox
and WebKit. Select the installed Compose provider through `TEST_COMPOSE_CLI`
when necessary. No real Google account, customer records or developer database is
used. See the [application guide](../apps/web/app/README.md) for route, SSR and
challenge-restart behavior and the remaining manual device/provider checks.

## Affected end-to-end specs

Run an E2E project's affected specs with the same Nx and area filters as pull requests.
This compares committed changes from the merge base of `origin/main` and `HEAD`.
Set `NX_BASE` and `NX_HEAD` to compare other revisions.

```sh
pnpm exec tsx tools/e2e-impact/cli.ts run web-app-e2e
pnpm exec tsx tools/e2e-impact/cli.ts select
```

`run` accepts `web-app-e2e`, `web-api`, `web-gateway` or `web-site`.
For `web-app-e2e` it includes foundations and the applicable auth browsers.
`select` previews the area filter across all suites without running tests.
Add paths after `select` to preview a synthetic diff against the working tree.
Selection reasons appear on stderr. Stdout remains the JSON job list.

Use native Playwright area tags for the features the assertions verify. Signing
in or opening a vault as setup is covered by the specs that verify those flows.
Use `@pwd-auth` for password sign-up, sign-in, reauthentication, and changes. Use `@pwd-reset` for password reset.
For files that verify several features, tag individual tests or describes. The
selector runs whole spec files, so the guard allows up to three distinct area
tags across a file. Record genuine cross-feature exceptions and their allowed
tags in [the impact map](../tools/e2e-impact/map.ts).
Map feature-specific files and directories to their own tags and shared modules
to the features that use them.
Changed XLIFF units use their source locations from the compared revisions.
Localized catalogs can inherit locations by unit ID from the canonical catalog.
For listed shared code and Playwright helpers, the selector walks the reverse
import graph in both revisions to find importing specs or tagged sources.
Vitest specs and helpers select no E2E specs when the graph finds no production
or Playwright importers in either revision. Repository documentation and the
root `.env.example` template also select no E2E specs.
Changes to a project's `project.json` run all specs for the E2E projects Nx
marks affected by those config files. The selector also includes specs selected
by other changes. Deployment commands with their own checks select no Playwright specs.
Unresolved dependencies on an impact path, missing translation locations, and
unclassified changes run all specs for the Nx-affected E2E projects. If the
import graph is unreadable or an import target cannot be determined, the selector
runs every E2E suite. The impact check rejects unreadable import graphs.
The CI workflow, lockfile, and workspace-wide configuration also trigger full
E2E runs. The workflow file itself does not invalidate Nx task caches.
Pushes to main use the last successful main push as `NX_BASE`, so changes from
failed or cancelled runs are included in the next comparison. If CI finds no
previous successful main push, it runs every E2E suite.
Manual CI runs execute the full suites. There is no scheduled nightly run.
CI assigns whole auth spec files to up to three WebKit groups and up to two
groups each for Chromium and Firefox, placing the heaviest remaining file in
the lightest group. It uses the browser's median recorded duration for
unmeasured files and test counts for browsers with no timings yet.
Pull requests also stress the first four directly changed `*.auth.spec.ts` files
in sorted path order, using the PR diff. Each eligible auth browser runs those
files with `--repeat-each=3 --retries=0 --fail-on-flaky-tests`. A stress failure
fails the required CI check. Pushes and manual runs skip the stress pass.

Regular E2E jobs upload `e2e-durations-*` artifacts for seven days, including
partial timings when tests fail. Each row records the Playwright project, spec
path, summed test milliseconds (including retries), and number of distinct
tests recorded, including skips.
Download and extract artifacts from several successful CI runs into separate
subdirectories under one directory, then regenerate the sorted timings file.
After a spec split or move, use artifacts from the new layout so the merge
reflects the current paths and timings.

```sh
pnpm exec tsx tools/e2e-impact/cli.ts merge-durations /path/to/downloaded-artifacts
```

The command uses the median per project and spec. Review
[`durations.json`](../tools/e2e-impact/durations.json) before committing it.
Run `pnpm nx run web-app-e2e:e2e-impact-check` to check the map, tags, selector
and timing paths without browsers.
CI runs this check before building, so load compiled applications from test bodies or hooks.
