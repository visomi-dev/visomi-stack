#!/bin/bash
set -euo pipefail

fixture_dir=${VAULT_FIXTURES:?VAULT_FIXTURES must name the shared fixture directory}
test "$(find "$fixture_dir" -maxdepth 1 -type f -name '*.json' | wc -l)" -eq 8
python3 -m http.server 8765 --bind 127.0.0.1 --directory "$fixture_dir" &
fixture_server=$!
trap 'kill "$fixture_server"' EXIT
curl -fsS --retry 5 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:8765/crypto-v1.json > /dev/null

gradle --no-daemon -p libs/go/vault/tests/android connectedDebugAndroidTest
python3 - <<'PY'
from pathlib import Path
from xml.etree.ElementTree import parse

reports = Path("libs/go/vault/tests/android/build/outputs/androidTest-results").rglob("TEST-*.xml")
names = {case.get("name") for path in reports for case in parse(path).iter("testcase")}
if names != {"allFixtures", "productionBindingReportsErrors"}:
    raise SystemExit(f"Unexpected Android instrumentation tests: {names}")
PY
