#!/bin/sh
set -eu

project=${1:?expected an Apple project}
target=${2:?expected an Apple target}

missing() {
  if [ "${CI:-}" != true ] && { [ "$target" = lint ] || [ "$target" = typecheck ]; }; then
    echo "Warning: $1 is unavailable. $project:$target was skipped and is uncached." >&2
    exit 0
  fi
  echo "$1 is required for $project:$target." >&2
  exit 1
}

[ "$(uname -s)" = Darwin ] || missing macOS
xcodebuild -version >/dev/null 2>&1 || missing Xcode

case "$project" in
  apple-app) scheme=VisomiStack ;;
  apple-app-e2e) scheme=VisomiStackE2E ;;
  *) echo "Unknown Apple project: $project" >&2; exit 1 ;;
esac

output="$PWD/../../../dist/apps/apple/$project"

build() {
  platform=$1
  action=$2
  shift 2
  case "$platform" in
    macos)
      set -- -sdk macosx -destination 'platform=macOS' CODE_SIGN_IDENTITY=- "$@"
      ;;
    ios)
      destination='generic/platform=iOS Simulator'
      if [ "$action" = test ]; then
        destination="platform=iOS Simulator,name=${IOS_SIMULATOR_NAME:-iPhone 17},OS=${IOS_SIMULATOR_OS:-latest}"
      fi
      set -- -sdk iphonesimulator -destination "$destination" CODE_SIGNING_ALLOWED=NO "$@"
      ;;
  esac
  xcodebuild -project VisomiStack.xcodeproj -scheme "$scheme" \
    -derivedDataPath "$output/$platform" "$@" "$action"
}

run_test() {
  command -v jq >/dev/null 2>&1 || missing jq
  results=$(mktemp -d)
  trap 'rm -rf "$results"' EXIT
  bundle="$results/tests.xcresult"
  build "$1" test -parallel-testing-enabled NO -resultBundlePath "$bundle"
  xcrun xcresulttool get test-results summary --path "$bundle" > "$results/summary.json"
  if ! jq -e '.passedTests >= 1 and .failedTests == 0 and .skippedTests == 0' "$results/summary.json" >/dev/null; then
    echo "No complete passing $scheme test run for $1." >&2
    exit 1
  fi
  echo "$scheme tests passed on $1."
  rm -rf "$results"
  trap - EXIT
}

case "$target" in
  lint)
    swift format lint --help >/dev/null 2>&1 || missing swift-format
    command -v swiftlint >/dev/null 2>&1 || missing SwiftLint
    [ "$(swiftlint version)" = 0.63.2 ] || missing "SwiftLint 0.63.2"
    if [ "$project" = apple-app ]; then
      set -- Sources Tests
    else
      # swift-format strips the working directory as a string prefix.
      cd ../app-e2e
      set -- Tests
    fi
    swift format lint --strict --recursive "$@"
    swiftlint lint --strict "$@"
    ;;
  typecheck)
    build macos build-for-testing
    build ios build-for-testing
    ;;
  build)
    build macos build
    build ios build
    ;;
  test)
    run_test macos
    ;;
  e2e)
    run_test macos
    run_test ios
    ;;
  *) echo "Unknown Apple target: $target" >&2; exit 1 ;;
esac
