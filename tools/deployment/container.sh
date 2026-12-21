#!/usr/bin/env bash
set -euo pipefail

engine=${CONTAINER_ENGINE:-${TEST_COMPOSE_CLI:-docker}}
project=visomi-stack-ci-$$
export CONTAINER_CHECK_IMAGE="$project-gateway"
export SITE_ORIGIN=https://site.example.test
export AUTH_ORIGIN=https://auth.example.test
export APP_ORIGIN=https://app.example.test
export VAULT_ORIGIN=https://vault.example.test
export AUTH_RP_ID=${AUTH_ORIGIN#https://}
export VAULT_RP_ID=${VAULT_ORIGIN#https://}
export NG_ALLOWED_HOSTS="${SITE_ORIGIN#https://},$AUTH_RP_ID,${APP_ORIGIN#https://},$VAULT_RP_ID"

compose() {
  "$engine" compose -f tools/deployment/compose.container-check.yaml -p "$project" "$@"
}

"$engine" build --target runtime --build-arg APP_NAME=worker --tag "$project-worker" .
"$engine" build --target runtime --tag "$CONTAINER_CHECK_IMAGE" .
test "$("$engine" image inspect --format '{{.Config.User}}' "$CONTAINER_CHECK_IMAGE")" = node
trap 'compose down --volumes >/dev/null' EXIT
compose up --detach
container=$(compose ps --quiet gateway)
endpoint=http://$(compose port gateway 8080)

for attempt in $(seq 1 60); do
  if curl --fail --silent -H 'Host: healthcheck.railway.app' "$endpoint/healthz" >/dev/null; then
    break
  fi
  if [ "$("$engine" inspect --format '{{.State.Running}}' "$container")" != true ]; then
    echo 'Gateway exited before becoming ready.' >&2
    exit 1
  fi
  sleep 1
done

# Exercise the host-root documents and legacy redirects against the built image.
node tools/deployment/smoke.mjs "$SITE_ORIGIN" "$AUTH_ORIGIN" "$APP_ORIGIN" "$VAULT_ORIGIN" "$endpoint"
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
