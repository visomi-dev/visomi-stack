# @visomi/stack

Stack defines repository conventions and checks them with `stack-check`. Version
0.1.1 includes the spec API, the `stack.json` schema, the CLI, and two custom
ESLint rules. The release excludes an Nx plugin, preset, generators, migrations,
and automatic fixes. The checker runs with Node.js 24 and Git.

## Install and configure

```sh
pnpm add -D -E @visomi/stack@0.1.1
```

Add `stack.json` at the Git repository root.

```json
{
  "$schema": "./node_modules/@visomi/stack/stack.schema.json",
  "stack": "0.1.1",
  "profiles": ["cli"],
  "deployables": [],
  "exceptions": []
}
```

Select the profiles that match your repository and list each deployable with
its `name`, `projects`, and `image` (the Dockerfile path). The checker applies
the union of the selected rules. `web` includes Angular version alignment.
`jobs`, `cli`, and `game` use the common rules in 0.1.1. Image rules apply to
all declared deployables.

Pre-push runs affected lint and typecheck in both modes. The optional `checks`
field selects where builds, tests, E2E, and the remaining checks run. Omit it
or set it to `"github"` to use GitHub Actions. To switch to local checks, set
`"checks": "local"`, run the required checks from `.husky/pre-push` so failures
block pushes, and change every GitHub workflow trigger to `workflow_dispatch`
or `workflow_call`. Keep the workflow files so you can restore their automatic
triggers when switching back to GitHub.

Run the checker from the Git repository root.

```sh
pnpm exec stack-check
pnpm exec stack-check --json
pnpm exec stack-check --sarif stack-results.sarif
```

The checker reads tracked and unignored files from the Git working tree,
including untracked edits. It reports open, baselined, and excepted findings.
An open error, stale suppression, invalid configuration, or baseline growth
gives exit code 1. Open warnings are reported with exit code 0 when there are no
blocking problems. The ESM spec API exports `spec`, `stackConfigSchema`, and
`baselineSchema` from `@visomi/stack`.

## Baseline and exceptions

Initialize `stack-baseline.json` once with
`pnpm exec stack-check --init-baseline`. The command requires that the file be
absent and records the current findings that lack exceptions. Entries identify
findings by the rule ID and exact repository-relative path.

When you fix a finding, remove its entry or run
`pnpm exec stack-check --update-baseline`. The update only removes entries for
findings that disappeared. Commit the baseline with the repository.

An exception names one exceptable rule, one or more exact finding paths, a
nonblank reason, and an ADR link. Use a repository-relative Markdown link or an
HTTP(S) URL for the decision. Remove the exception when it covers no findings.
Security and privacy rules cannot be excepted.

## CI

Run `pnpm exec stack-check` after installing dependencies. On pull requests,
compare against the baseline at the target branch's base commit so CI rejects
baseline growth. Fetch that commit and set `BASE_SHA` to its SHA before running
this step.

```bash
if git cat-file -e "$BASE_SHA:stack-baseline.json"; then
  baseline=$(mktemp)
  trap 'rm -f "$baseline"' EXIT
  git show "$BASE_SHA:stack-baseline.json" > "$baseline"
  pnpm exec stack-check --base-baseline "$baseline"
else
  pnpm exec stack-check
fi
```

## ESLint rules

Import the custom rules plugin into an ESLint flat config and enable the rules
for the files your parsers handle. `max-logical-nesting` limits nesting across
different logical operators. `template-sibling-newlines` separates multiline
template siblings with a blank line.

```js
import stack from '@visomi/stack/eslint';

export default [
  {
    files: ['**/*.js'],
    plugins: { stack },
    rules: { 'stack/max-logical-nesting': 'error' },
  },
];
```

Register the same plugin in your template config to enable
`stack/template-sibling-newlines` with your template parser.

## Rules

All v0 rules have severity `error`. The layout checks inspect Nx projects
declared in `project.json` under `apps/` and `libs/`.

### Layout app path

`layout/app-path` requires app roots at `apps/<platform>/<name>`. Assign the
platform by the application's primary interface.

- `web` holds HTTP or WebSocket applications.
- `jobs` holds workers.
- `cli` holds command-line applications.
- `apple` holds native iOS and macOS apps built from one Swift code base.
- `android` holds native Android apps.
- `windows` holds native Windows apps.
- `linux` holds native Linux apps.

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
declared `@nx/*` packages use the spec's Nx major.minor, currently `24.1`.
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

`automation/ci-steps` requires Nx lint, typecheck, test, build, and
`stack-check` in GitHub workflow job steps with `"checks": "github"` or in
`.husky/pre-push` with `"checks": "local"`. In local mode it also flags each
workflow with triggers other than `workflow_dispatch` and `workflow_call`,
and checks whose failure can be swallowed by a shell `||` list do not count.

For `stack-check`, the rule accepts an Nx target or a CLI command such as
`pnpm exec stack-check` or `npx stack-check`. Help and version commands do
not count. The checker recognizes individual Nx targets, target lists in
`affected` and `run-many`, and the `NX_TASK_COMMAND` selector.

### Automation git hooks

`automation/git-hooks` requires lint-staged in `.husky/pre-commit` and
commitlint in `.husky/commit-msg` in both modes. In GitHub mode it also
requires Nx affected lint and typecheck in `.husky/pre-push`. In local mode
`automation/ci-steps` checks the full set of pre-push targets.

Both automation rules recognize the `run_hook` wrapper and follow repository
shell scripts invoked by literal paths from the repository root, such as
`sh tools/checks/verify.sh static` and `./tools/checks/verify.sh static`. They
inspect the scripts without executing them or interpreting stage arguments.
Comments do not count.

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
`dockerfilePath` match the deployable.
