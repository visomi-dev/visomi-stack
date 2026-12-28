---
name: e2e-impact
description: 'Use when adding, editing, splitting, or tagging a Playwright spec or helper, adding source files or folders that need an impact mapping, fixing an e2e-impact-check failure, or speeding up E2E CI.'
---

# Keep E2E selection precise and CI groups balanced

Read [Affected end-to-end specs](../../../docs/development.md#affected-end-to-end-specs) for tag conventions,
selection rules, and the CI duration refresh procedure. Run the examples from the repository root.

## Tag and split specs

- Tag the feature the assertions verify. For example, [password reset](../../../apps/web/app-e2e/auth/password-reset.auth.spec.ts)
  uses `@pwd-reset` even though setup signs up a user. Follow the linked guide for test-level tags and cross-feature exceptions.
- Split a file when it covers more than one independently verifiable feature or its measured time in
  [durations.json](../../../tools/e2e-impact/durations.json) dominates its CI group. Keep journeys whose steps depend
  on each other together, even when they are slow.
- Move tests without rewriting their bodies. Preserve titles, enclosing describes, hooks, fixtures, and browser coverage.
  Share only the setup that the resulting specs need, using narrow helpers.
- Check the filename-based `testIgnore` entries in [playwright.config.mts](../../../apps/web/app-e2e/playwright.config.mts)
  when moving auth tests. For example, the persistence split kept both resulting files excluded in Firefox and WebKit.

## Verify a split

For an auth split, run this in Bash or Zsh before editing. The comparison keeps project names, describe titles, test
titles, and duplicate entries while ignoring source filenames and locations. For another suite, use its Playwright
config with the same projects before and after.

```sh
e2e_lists=$(mktemp -d)
list_e2e() (
  set -o pipefail
  E2E_AUTH=true pnpm exec playwright test --config apps/web/app-e2e/playwright.config.mts --list --reporter=json |
    jq -ce '
      def entries($groups):
        (.specs[]? | .title as $title | .tests[] | [.projectName, $groups, $title]),
        (.suites[]? | entries($groups + [.title]));
      .suites[] | entries([])
    ' |
    LC_ALL=C sort
)
list_e2e > "$e2e_lists/before"
```

After editing, use the same shell. Both listings must succeed and the diff must be empty.

```sh
list_e2e > "$e2e_lists/after" && diff -u "$e2e_lists/before" "$e2e_lists/after"
```

## Map code and preview selection

Check existing rules in [map.ts](../../../tools/e2e-impact/map.ts) before adding a file or directory pattern.

- Use `sourceTags` for feature code with known coverage. Match the smallest stable path and include the areas it
  can affect. Check overlapping globs because their tags are combined.
- Use `viaImportGraph` for shared runtime modules and helpers whose importers lead to the affected sources or specs.
- Use `noE2e` only when the path cannot affect runtime behavior, Playwright tests, or their setup.
- Use `runAll` as a last resort for global inputs whose impact cannot be narrowed safely.

```sh
pnpm exec node --import tsx tools/e2e-impact/cli.ts select apps/web/api/src/auth/password/service.ts
```

Pass the changed repository-relative file paths. Read stderr for the matched tag, spec, import chain, or `runAll:`
reason and check the JSON spec lists on stdout. See the development guide for full-run triggers. For unexpected full
selection, map the unclassified path, resolve the reported import or resource, or restore missing translation
locations. Keep global rules when their impact really is global.

Main pushes select against the last successful main push and run every suite when CI finds no successful base.
Manual CI runs are full. There is no scheduled nightly run.

## Refresh timings and run the guard

Refresh timings after splitting or moving specs or when auth group runtimes drift apart. Use the development guide's
CI artifact merge procedure. Never invent or hand-edit timings. The per-browser group limits are set in `authGroupLimits`
in [auth-groups.ts](../../../tools/e2e-impact/auth-groups.ts).

```sh
pnpm nx run web-app-e2e:e2e-impact-check
```

Fix the reported tag, discovery, mapping, unreadable import, or stale timing path and rerun the guard. Never skip,
weaken, retry, or untag a test to save time. Get the user's decision before adding a nightly suite or scheduling extra
full runs.
