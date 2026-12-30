#!/bin/sh
set -eu

assert_eq() {
  if [ "$1" != "$2" ]; then
    printf '%s: expected %s, got %s\n' "$3" "$1" "$2" >&2
    exit 1
  fi
  printf '%s: %s\n' "$3" "$2"
}

selector=tools/checks/native-platforms.sh
api=apps/web/api/src/auth/password/service.ts
contract=libs/shared/api-contract/openapi.json
all='["android","apple","linux","windows"]'

assert_eq '["android"]' "$(sh "$selector" affected apps/android/app/build.gradle.kts)" "Android only"
assert_eq '["apple"]' "$(sh "$selector" affected apps/apple/app/Sources/VisomiStackApp.swift)" "Apple only"
assert_eq '["apple"]' "$(sh "$selector" affected apps/apple/app-e2e/Tests/TitleUITests.swift)" "Apple UI test only"
assert_eq '["linux"]' "$(sh "$selector" affected apps/linux/app/ci-packages.sh)" "Linux CI setup"
assert_eq '["windows"]' "$(sh "$selector" affected apps/windows/app/src/VisomiStack.csproj)" "Windows only"
assert_eq '["windows"]' "$(sh "$selector" affected apps/windows/app-e2e/TitleTests.cs)" "Windows UI test only"
assert_eq '["windows"]' "$(sh "$selector" affected apps/windows/global.json)" "Windows SDK pin"
assert_eq '["android","linux"]' "$(sh "$selector" affected apps/android/app/build.gradle.kts apps/linux/app/ci-packages.sh)" "Android and Linux changed"
assert_eq '[]' "$(sh "$selector" affected "$api")" "Internal API edit"
assert_eq '[]' "$(sh "$selector" affected "$contract")" "Contract edit selects no native app shell"
assert_eq '[]' "$(pnpm nx show projects --affected --files "$api" -p shared-api-contract --json)" "Internal API edit leaves contract job unselected"
assert_eq '["shared-api-contract"]' "$(pnpm nx show projects --affected --files "$contract" -p shared-api-contract --json)" "Published contract selects native client job"
assert_eq "$all" "$(sh "$selector" full)" "Full selection"
assert_eq "$all" "$(sh "$selector" affected .github/workflows/ci.yml)" "CI workflow edit"
assert_eq "$all" "$(sh "$selector" affected "$selector")" "Selection script edit"
