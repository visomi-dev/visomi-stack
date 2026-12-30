---
title: Stack conformance
status: Accepted design; not implemented
date: 2026-12-22
owners: Product owner
related: [VIS-288]
---

# Stack conformance

## Context

Repositories drift after migrating to visomi-stack conventions. Copies diverge,
and there is no machine-readable definition of alignment.

| Area       | Observed drift                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------- |
| Nx version | Pixora uses Nx 24.1.1. The stack, Nive and visomi.dev use 24.0.1.                              |
| Decisions  | Nive carries a copy of a stack ADR.                                                            |
| Web layout | visomi.dev still has `apps/ng-website` alongside `apps/web/*`.                                 |
| Job layout | The stack, Pixora and visomi.dev keep the worker at `apps/worker`, without a platform segment. |
| Tooling    | The stack has no top-level `packageManager` field.                                             |

On 2026-12-22, the stack moved to Nx 24.1.1 (VIS-308).

A migrated repository must be able to show 100% alignment with the Stack version
it uses, apart from declared exceptions. A new repository starts aligned.

## Decision overview

This repository builds one versioned package, `@visomi/stack`. It has three parts.

1. The spec, which carries rules as data and documentation for those rules.
2. `stack-check`, which checks a repository against the spec.
3. An Nx plugin with a preset, generators, sync generators and migrations.

All three version together, so “aligned to Stack X.Y” has one meaning. This
repository uses the plugin from source and runs `stack-check` on itself first.

## Decisions taken by the product owner on 2026-12-22

1. **Publishing.** Publish `@visomi/stack` as a public npm package under the npm
   user scope `visomi`, with `access: public`. Publish the first version manually.
   Then configure npm trusted publishing on the existing package. Later releases
   come from GitHub Actions using OIDC. Keep private data out of the public spec
   and its documentation.

   **2026-12-22 update.** Publish the first version by approving a terminal
   stage with 2FA. The workflow stages later versions with trusted publishing.
   See [Release @visomi/stack](../../development.md#release-visomistack).

2. **Spec format.** Define the rules in a typed TypeScript module and validate
   them with Zod. The package emits a JSON Schema for per-repository `stack.json`
   files.

3. **Platform layout.** Put apps in `apps/<platform>/<name>` and derive Nx
   project names from their paths.

   - `apps/web` holds apps that serve HTTP or WebSocket as their primary
     interface. Gateway, API, realtime (WebSocket), edge and frontends stay there.
   - Outgoing requests do not qualify an app for `apps/web`. A worker that
     drives a headless browser still belongs in `apps/jobs`. Auxiliary endpoints
     such as `/healthz` or metrics leave the platform unchanged.
   - Queue workers go in `apps/jobs/<name>`. The worker moves to
     `apps/jobs/worker` and becomes the Nx project `jobs-worker`.
   - CLIs stay in `apps/cli/<name>`.

   This requires one move each in the stack, Pixora and visomi.dev. Nive has no
   worker.

   **2026-12-30 update.** The platform list now includes `apple` for native iOS
   and macOS apps from one Swift code base, `android` for native Android apps,
   `windows` for native Windows apps, and `linux` for native Linux apps. Keep
   E2E projects in `<name>-e2e` siblings and derive their Nx names from their
   paths. See [Native applications](native-apps.md).

4. **Versions.** All repositories share the same major.minor for Nx and
   `@nx/*`, and the same major.minor for Angular. Patch versions may differ.
   TypeScript and Node follow the ranges declared by each Stack release.

5. **Images.** Provide one image per deployable unit declared in `stack.json`.
   Today's shared image stays together as one deployable unit.

6. **Enforcement.** From day one, only new errors block CI. Each repository
   commits a baseline of existing findings. The baseline can only shrink.

   - `stack-check --update-baseline` may remove fixed entries and cannot add
     entries.
   - CI fails if the baseline gains any entry compared with the target branch.
   - CI fails if a baseline entry no longer matches a finding. Fixed entries
     must be removed.

   A finding outside the baseline and exceptions is an error once its rule is
   enforced. New rules start as warnings under the
   [release policy](#versioning-and-migrations).

7. **Exceptions.** Declare exceptions per rule and per path in `stack.json`.
   Each needs a `reason` and an ADR link. Exceptions have no expiry date. Review
   all exceptions at each Stack major release. Security and privacy rules cannot
   be excepted. An exception that no longer matches any finding fails the check.

8. **CI and hooks.** Check for the required steps. Repositories can organize
   their files independently and add jobs.

   - CI runs lint, typecheck, test, build and `stack-check`.
   - Pre-commit runs lint-staged.
   - Commit-msg checks conventional commits.
   - Pre-push runs affected lint and typecheck.

   **2026-12-28 update.** The optional `checks` field in `stack.json` defaults to
   `github`, where workflow steps run all five required checks and pre-push
   runs affected lint and typecheck. With `local`, pre-push runs all five
   checks, including lint and typecheck, and workflows use only
   `workflow_dispatch` and `workflow_call`. Keep the workflows for a future
   switch back to GitHub. Pre-commit and commit-msg are required in both modes.

9. **Scope and order.** Roll out to Nive, then visomi.dev, then Pixora. athena
   and papiro are out of scope for now.

## Spec and `stack.json`

Each rule has the following fields.

| Field        | Meaning                                                          |
| ------------ | ---------------------------------------------------------------- |
| `id`         | Stable identifier such as `layout/app-path`.                     |
| `category`   | Area of the spec the rule belongs to.                            |
| `severity`   | `error` or `warn`.                                               |
| `autofix`    | Optional reference to a generator or migration.                  |
| `exceptable` | Whether an exception is allowed. False for security and privacy. |
| Docs anchor  | The location of the rule's documentation.                        |

Profiles turn rule sets on or off in `stack.json`. Example profiles are `web`,
`jobs`, `cli` and `game`.

### Example configuration

This `stack.json` uses a sample app, deployable and exception. The schema path
illustrates a file from the installed package. The `decision` path points back
to this example to illustrate a repository-relative ADR link.

```json
{
  "$schema": "./node_modules/@visomi/stack/stack.schema.json",
  "stack": "0.2.0",
  "profiles": ["web"],
  "deployables": [
    {
      "name": "sample-web",
      "projects": ["web-sample"],
      "image": "apps/web/sample/Dockerfile"
    }
  ],
  "exceptions": [
    {
      "rule": "imports/alias-pattern",
      "paths": ["apps/web/sample/src/compat.ts"],
      "reason": "Keep the sample adapter's legacy alias during its migration.",
      "decision": "docs/architecture/adr/stack-conformance.md#example-configuration"
    }
  ]
}
```

Commit the baseline separately as `stack-baseline.json`. Each entry contains a
rule ID and a path or subject that identifies the finding.

## What `stack-check` verifies

| Category                      | Checks                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Structure and naming          | Platform layout, kebab-case, `<app>-e2e` siblings, project names derived from paths and required files per project kind.                                             |
| Module boundaries and imports | Required tags, baseline `depConstraints` at error, the alias pattern and no deep imports into another project's `src`. Executables import only compiled app exports. |
| `nx.json`                     | Plugins, `namedInputs`, `targetDefaults` and required targets per project kind.                                                                                      |
| tsconfig                      | Base options, extends and references. Nx sync generators keep them up to date. The checker verifies them.                                                            |
| ESLint                        | Repositories extend the package's shared config and set required rules to error. This repository's custom rules live in `libs/tooling/nx-stack/src/eslint`.          |
| Hooks and CI                  | The required CI and hook steps in decision 8.                                                                                                                        |
| Images                        | Each deployable has an image with a pinned base image, a non-root user and a `/healthz` health check.                                                                |
| Versions                      | A `packageManager` field, the Node engine and the Nx and Angular major.minor from decision 4. `stack.json` must not lag the installed package.                       |
| Agent files                   | `CLAUDE.md` and `AGENTS.md` have the generated pointer block with the spec version.                                                                                  |

The checker prints a human-readable report and supports `--json` and SARIF
output. SARIF can annotate pull requests. Errors outside the baseline and
exceptions give exit code 1. `--fix` applies the spec's autofixes through the
same generators.

## Preset and generators

The preset runs as `create-nx-workspace --preset=@visomi/stack`. It creates the
following files and configuration.

- `nx.json`, a base tsconfig, ESLint configuration, hooks and a CI workflow.
- `stack.json`.
- Generated agent pointer blocks.
- Podman Compose for development dependencies.
- An image template.

| Generator    | What it creates                                               |
| ------------ | ------------------------------------------------------------- |
| `app`        | An app with `--platform` (`web`, `jobs`, `cli`) and `--kind`. |
| `lib`        | A library with `--scope` and `--type`.                        |
| `e2e`        | An end-to-end project.                                        |
| `deployable` | A deployable unit.                                            |
| `adr`        | An ADR.                                                       |

This repository's CI runs a golden test that generates every combination and
requires a clean `stack-check` result.

## Versioning and migrations

The package follows semver and uses `nx release` with conventional commits.
New rules ship as `warn` in a minor release, with a migration where possible.
They become `error` in the next major release. A change that breaks a
conforming repository without an automatic migration requires a major release.

`migrations.json` follows the Nx format. Migrations are idempotent `Tree`
generators tested against fixtures.

1. Run `nx migrate @visomi/stack@<v>`.
2. Run `nx migrate --run-migrations`.

When a change requires manual work, the migration leaves a TODO tagged with the
rule ID. Bumping the version in `stack.json` is the last step.

Consumers pin exact versions. Renovate proposes upgrades.

## The “migrate to Stack” skill and agent files

The skill ships in the package and syncs into `.agents/skills/stack-migrate/`.
It follows this loop.

1. Run `stack-check --json`.
2. Group findings by rule.
3. Apply autofixes. Use `@nx/workspace:move` for moves.
4. Run the check again until there are no errors outside the baseline.
5. Open a pull request and leave it for review and merge.

The skill never edits the spec, declares an exception or grows the baseline.
It can propose an exception for a human to decide. The check result determines
acceptance.

Each repository's `CLAUDE.md` and `AGENTS.md` carry a generated pointer block
with the following information.

- The spec version.
- The command to run the check.
- The locations of exceptions and the baseline.
- A pointer to the rule documentation.

Repository-specific agreements stay outside the generated block.

## Phased plan

0. Record the accepted design in this ADR.
1. Add spec v0 and the checker to this repository, with its own baseline. Move
   `tools/lint-rules` into the plugin project. Fix this repository's findings by
   moving the worker to `apps/jobs/worker` and setting `packageManager`.
2. Add the plugin generators, sync generators and golden tests. Publish `0.x`
   manually, then set up trusted publishing.
3. Roll out to Nive, then visomi.dev, then Pixora. Set up each baseline and
   document exceptions in ADRs. Use the skill to migrate each repository.
4. Add the preset for new projects, migrations for later changes and Renovate.
   Release `1.0` once all three repositories are on Stack.

## Consequences

- Maintain one more release artifact. Rules need stable IDs, and spec changes
  need migrations.
- Alignment becomes measurable. New repositories start aligned, and migrations
  make upgrades mechanical.

| Risk               | Mitigation                                                                 |
| ------------------ | -------------------------------------------------------------------------- |
| Over-specification | Check the steps in decision 8 and use profiles to limit which rules apply. |
| Baseline rot       | Allow the baseline to shrink only.                                         |
| Public package     | Keep private data out of the spec and its documentation.                   |

## Not decided here

- Phase 1 drafts the exact rule list for v0.
- The plugin project's final location is open. `libs/tooling/nx-stack` is the
  provisional location.
