#!/usr/bin/env bash
set -euo pipefail

engine=${CONTAINER_ENGINE:-${TEST_COMPOSE_CLI:-docker}}
mode=${CONTAINER_CHECK_MODE:-both}
project_base=visomi-stack-ci-$$

case "$mode" in
  both | single | split) ;;
  *) echo 'CONTAINER_CHECK_MODE must be both, single, or split.' >&2; exit 1 ;;
esac

export CONTAINER_CHECK_IMAGE="$project_base-gateway"
export SITE_ORIGIN=https://site.example.test
auth=https://auth.example.test
app=https://app.example.test
vault=https://vault.example.test
export NG_ALLOWED_HOSTS="${SITE_ORIGIN#https://},${auth#https://},${app#https://},${vault#https://}"

compose() {
  "$engine" compose --env-file /dev/null -f tools/deployment/compose.container-check.yaml -p "$project" "$@"
}

"$engine" build --target runtime --build-arg APP_NAME=worker --tag "$project_base-worker" .
"$engine" build --target runtime --tag "$CONTAINER_CHECK_IMAGE" .
test "$("$engine" image inspect --format '{{.Config.User}}' "$CONTAINER_CHECK_IMAGE")" = node

check_mode() (
  project="$project_base-$1"
  unset AUTH_ORIGIN APP_ORIGIN VAULT_ORIGIN REDIRECT_AUTH_ORIGIN REDIRECT_APP_ORIGIN REDIRECT_VAULT_ORIGIN

  if [ "$1" = single ]; then
    export REDIRECT_AUTH_ORIGIN="$auth" REDIRECT_APP_ORIGIN="$app" REDIRECT_VAULT_ORIGIN="$vault"
    export AUTH_RP_ID=${SITE_ORIGIN#https://} VAULT_RP_ID=${SITE_ORIGIN#https://}
  else
    export AUTH_ORIGIN="$auth" APP_ORIGIN="$app" VAULT_ORIGIN="$vault"
    export AUTH_RP_ID=${auth#https://} VAULT_RP_ID=${vault#https://}
  fi

  trap 'compose down --volumes >/dev/null' EXIT
  compose up --detach
  container=$(compose ps --quiet gateway)
  endpoint=http://$(compose port gateway 8080)

  for attempt in $(seq 1 60); do
    if curl --fail --silent --max-time 2 -H 'Host: healthcheck.railway.app' "$endpoint/healthz" >/dev/null; then
      break
    fi
    if [ "$("$engine" inspect --format '{{.State.Running}}' "$container")" != true ]; then
      echo 'Gateway exited before becoming ready.' >&2
      exit 1
    fi
    if [ "$attempt" -eq 60 ]; then
      echo 'Gateway did not become ready in time.' >&2
      exit 1
    fi
    sleep 1
  done

  node tools/deployment/smoke.mjs --mode "$1" --endpoint "$endpoint" "$SITE_ORIGIN" "$auth" "$app" "$vault"
  compose exec -T gateway node --input-type=module -e '
  import assert from "node:assert/strict";
  import { spawnSync } from "node:child_process";
  import { existsSync } from "node:fs";
  assert.notEqual(process.getuid(), 0);
  for (const entrypoint of ["libs/backend/db/tools/migrate.mjs", "libs/backend/shared/tools/database/migrate.mjs"]) {
    const result = spawnSync(process.execPath, [entrypoint], { env: { ...process.env, DATABASE_URL: "" }, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "database_migration_failed\n");
  }
  for (const path of ["node_modules/nx", "node_modules/typescript", "node_modules/vitest", "/usr/local/bin/pnpm"]) {
    assert.equal(existsSync(path), false, "Build tooling must stay outside the runtime image");
  }
  '
  compose stop --timeout 10 gateway >/dev/null
  test "$("$engine" inspect --format '{{.State.ExitCode}}' "$container")" = 0
)

if [ "$mode" = both ]; then
  check_mode single
  check_mode split
else
  check_mode "$mode"
fi
