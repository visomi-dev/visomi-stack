# Stack conformance

This private Nx library defines Stack v0.1.0 and checks a repository against it.
Run these commands from the repository root.

```sh
pnpm nx run nx-stack:stack-check
pnpm nx run nx-stack:stack-schema
pnpm exec tsx libs/tooling/nx-stack/src/main.ts --json
pnpm nx run nx-stack:stack-check --sarif stack-results.sarif
```

The checker reads tracked and unignored files from the Git working tree,
including untracked edits. It reports open, baselined, and excepted findings.
An open error, stale suppression, invalid configuration, or baseline growth
gives exit code 1. Open warnings are reported with exit code 0 when there are no
blocking problems. Use the direct CLI invocation for machine-readable stdout.

`stack.json` selects the spec release and profiles, declares deployable images,
and lists exceptions. The generated [JSON Schema](stack.schema.json) describes
the file format. The checker applies the union of rules selected by the
profiles. `web` includes Angular version alignment. `jobs`, `cli`, and `game`
use the common rules in v0. Image rules apply to all declared deployables.

## Shared ESLint plugin

The root ESLint config imports the plugin and script config from
[`src/eslint/index.mjs`](src/eslint/index.mjs). The colocated regression specs
run with `pnpm nx run nx-stack:test`, and the rules are included in that target's
coverage report.

## Baseline and exceptions

Initialize `stack-baseline.json` once with
`pnpm nx run nx-stack:stack-check --init-baseline`. The command requires that
the file be absent and records the current findings that lack exceptions.
Entries identify findings by the rule ID and exact repository-relative path.

When you fix a finding, remove its entry or run
`pnpm nx run nx-stack:stack-check --update-baseline`. The update only removes
entries for findings that disappeared. CI must reject baseline growth. On pull
requests, extract the target branch's baseline and pass its path as
`--base-baseline <file>`. CI uses the pull request base commit. When the base
has no baseline, CI prints a notice, skips the growth comparison, and runs the
full conformance check.

An exception names one exceptable rule, one or more exact finding paths, a
nonblank reason, and an ADR link. Use a repository-relative Markdown link or an
HTTP(S) URL for the decision. Remove the exception when it covers no findings.
Security and privacy rules cannot be excepted.

## Rules

All v0 rules have severity `error`. The layout checks inspect Nx projects
declared in `project.json` under `apps/` and `libs/`.

### Layout app path

`layout/app-path` requires app roots at `apps/<platform>/<name>`. Use `web`
for HTTP or WebSocket applications, `jobs` for workers, and `cli` for command
line applications. Assign the platform by the application's primary interface.

### Layout kebab case

`layout/kebab-case` requires lower-case letters, digits, and single hyphens
between words in each segment of an app or library's project root.

### Layout e2e sibling

`layout/e2e-sibling` requires a standalone E2E project to share its
application's parent directory and add `-e2e` to the application's directory
name. An E2E project can identify itself with the `type:e2e` tag or an
`-e2e` suffix in the project name or directory.

### Layout project name

`layout/project-name` joins the platform and app directory with a hyphen.
For example, `apps/web/api` is `web-api`, and `apps/web/api-e2e` is
`web-api-e2e`. The library naming policy is outside this rule's scope in v0.

### Versions package manager

`versions/package-manager` requires the spec's pinned pnpm version in the
root `packageManager` field, currently `pnpm@12.15.0`. Corepack integrity
suffixes are allowed.

### Versions node

`versions/node` requires the spec's Node range `24.x` in `engines.node` or
the Node entry in `devEngines.runtime`. When both are present, both must declare
the spec's range.

### Versions nx

`versions/nx` requires a root `nx` declaration and checks that it and all
declared `@nx/*` packages use the spec's Nx major.minor, currently `24.0`.
Exact versions and declarations prefixed with `~` or `^` are checked against
their stated major.minor. Patch versions can vary.

### Versions angular

`versions/angular` applies the same major.minor check to declared `@angular/*`
and `@angular-devkit/*` packages for the `web` profile. The current value is
`22.2`.

### Versions stack

`versions/stack` flags `stack.json` when its release is older than this
checker's spec. Use a three-part stable version.

### Automation ci steps

`automation/ci-steps` looks for Nx invocations of lint, typecheck, test, build,
and stack-check in workflow job steps. It recognizes individual Nx targets and
target lists in `affected` and `run-many`, including the workspace's
`NX_TASK_COMMAND` selector. The checker inspects shell lines in YAML `run`
steps and does not execute CI scripts.

### Automation git hooks

`automation/git-hooks` requires lint-staged in `.husky/pre-commit`, commitlint
in `.husky/commit-msg`, and Nx affected lint and typecheck in
`.husky/pre-push`. It recognizes the workspace's `run_hook` wrapper.

### Images file

`images/file` requires the Dockerfile path declared by each deployable to
exist in the repository.

### Images base pin

`images/base-pin` requires each external Dockerfile `FROM` to use a
non-`latest` tag or a SHA-256 digest. The checker resolves stage aliases and
simple image `ARG` defaults declared before the first stage. `scratch`
requires no tag. This security rule cannot be excepted.

### Images non root

`images/non-root` requires an explicit non-root `USER` in the final Dockerfile
stage or inherited from a named stage. It checks the declared username or
numeric UID. This security rule cannot be excepted.

### Images healthcheck

`images/healthcheck` requires a `/healthz` probe in the final Dockerfile stage
or inherited from a named stage. A static `healthcheckPath: '/healthz'` in
`.railway/railway.ts` is equivalent when the Railway service name and
`dockerfilePath` match the deployable. The repository declares one shared
`web-gateway` image for the gateway and worker. Its HTTP probe checks the
gateway, while the worker uses the same image with a different entrypoint.
