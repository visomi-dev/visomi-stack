#!/bin/sh
set -eu

project=${1:?expected an Android project}
target=${2:?expected an Android target}

missing() {
  if [ "${CI:-}" != true ] && { [ "$target" = lint ] || [ "$target" = typecheck ]; }; then
    echo "Warning: $1 is unavailable. $project:$target was skipped and is uncached." >&2
    exit 0
  fi
  echo "$1 is required for $project:$target." >&2
  exit 1
}

command -v java >/dev/null 2>&1 || missing "Java"
command -v gradle >/dev/null 2>&1 || missing "Gradle 8.13"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
if [ -z "$sdk" ] || [ ! -f "$sdk/platforms/android-35/android.jar" ] ||
  [ ! -d "$sdk/build-tools/35.0.0" ]; then
  missing "Android SDK platform 35 and build tools 35.0.0"
fi

case "$project:$target" in
  android-app:lint)
    report=build/intermediates/lint_intermediate_text_report/debug/lintReportDebug/lint-results-debug.txt
    rm -f "$report"
    gradle --no-daemon :ktlintCheck :detekt :lintDebug || {
      status=$?
      if [ -f "$report" ]; then
        grep -E '(^|: )Error: ' "$report" >&2 || :
      fi
      exit "$status"
    }
    exit 0
    ;;
  android-app:typecheck) set -- :compileDebugKotlin :compileDebugUnitTestKotlin ;;
  android-app:test) set -- :testDebugUnitTest ;;
  android-app:build) set -- :assembleDebug ;;
  android-app:package) set -- :assembleRelease -PandroidReleaseOrigin=https://stack.visomi.dev ;;
  android-app-e2e:lint) set -- :app-e2e:ktlintCheck :app-e2e:detekt ;;
  android-app-e2e:typecheck) set -- :app-e2e:compileDebugKotlin ;;
  android-app-e2e:e2e)
    [ -x "$sdk/platform-tools/adb" ] || missing "Android SDK platform tools"
    command -v python3 >/dev/null 2>&1 || missing "Python 3"
    started=$(python3 -c 'import time; print(time.time_ns())')
    gradle --no-daemon :app-e2e:connectedDebugAndroidTest
    python3 - "$started" <<'PY'
from pathlib import Path
from sys import argv
from xml.etree.ElementTree import parse

expected = {
    "showsAccessibleTitle",
    "rejectsTamperingAndMissingKey",
    "signsInThroughChromeAndRevokesSession",
    "opensAndEditsWebVault",
}
root = Path("../app-e2e/build/outputs/androidTest-results")
reports = [path for path in root.rglob("TEST-*.xml") if path.stat().st_mtime_ns >= int(argv[1])]
cases = [case for path in reports for case in parse(path).iter("testcase")]
for name in sorted(expected):
    matches = [case for case in cases if case.get("name") == name]
    if len(matches) != 1 or any(matches[0].find(status) is not None for status in ("skipped", "error", "failure")):
        raise SystemExit(f"The emulator test {name} did not report a pass.")
PY
    exit 0
    ;;
  *)
    echo "Unknown Android target: $project:$target" >&2
    exit 1
    ;;
esac

exec gradle --no-daemon "$@"
