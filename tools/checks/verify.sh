#!/bin/sh
set -eu

NX_TASK_COMMAND=${NX_TASK_COMMAND:-affected}
platform_projects='tag:platform:*'

static_checks() {
  pnpm nx format:check --base="$NX_BASE" --head="$NX_HEAD"
  cores=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN)
  pnpm nx "$NX_TASK_COMMAND" -t lint typecheck typecheck-tests emails-check deployment-check vectors-check api-contract-check --exclude="go-vault,$platform_projects" --parallel="$((cores > 3 ? 3 : cores))"
}

tests() {
  pnpm nx "$NX_TASK_COMMAND" -t build test mail-integration --exclude="go-vault,$platform_projects" --parallel=2
}

case "${1:-}" in
  static) static_checks ;;
  tests) tests ;;
  local)
    NX_TASK_COMMAND=affected
    pnpm nx run nx-stack:stack-check --parallel=2
    pnpm nx run web-app-e2e:e2e-impact-check
    static_checks
    native=$(pnpm nx show projects --affected -p "$platform_projects" --sep=,)
    if [ -n "$native" ]; then
      pnpm nx run-many -p "$native" -t lint typecheck
    fi
    tests
    pnpm nx run nx-stack:pack --parallel=2
    pnpm exec tsx tools/e2e-impact/cli.ts run
    containers=$(pnpm nx show projects --affected -t container-check --json)
    if [ "$containers" != '[]' ]; then
      pnpm nx affected -t container-check
      pnpm nx run web-gateway:jaeger-check
    fi
    ;;
  *)
    echo 'Usage: sh tools/checks/verify.sh static|tests|local' >&2
    exit 1
    ;;
esac
