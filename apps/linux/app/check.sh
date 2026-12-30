#!/bin/sh
set -eu

target=${1:?expected a Linux app target}

missing() {
  if [ "${CI:-}" != true ] && { [ "$target" = lint ] || [ "$target" = typecheck ]; }; then
    echo "Warning: $1 is unavailable. linux-app:$target was skipped and is uncached." >&2
    exit 0
  fi
  echo "$1 is required for linux-app:$target." >&2
  exit 1
}

require() {
  command -v "$1" >/dev/null 2>&1 || missing "$1"
}

command -v go >/dev/null 2>&1 || missing "Go"
export GOTOOLCHAIN=local

if [ "$target" != test ]; then
  require pkg-config
  require c++
  pkg-config --exists Qt6Core Qt6Qml || missing "Qt 6 development packages"
  [ "$(go env CGO_ENABLED)" = 1 ] || missing "Go CGO support"
fi

case "$target" in
  lint)
    for tool in gofmt golangci-lint qmlformat qmllint; do require "$tool"; done
    unformatted=$(gofmt -l main.go internal)
    if [ -n "$unformatted" ]; then
      gofmt -d main.go internal
      exit 1
    fi
    formatted=$(mktemp)
    trap 'rm -f "$formatted"' EXIT
    qmlformat --ignore-settings Main.qml > "$formatted"
    diff -u Main.qml "$formatted"
    qmllint --max-warnings 0 Main.qml
    go vet -mod=readonly ./...
    golangci-lint run --modules-download-mode=readonly ./...
    ;;
  typecheck)
    go build -mod=readonly ./...
    ;;
  test)
    go test -mod=readonly -count=1 ./internal/...
    ;;
  build)
    output=../../../dist/apps/linux/app
    mkdir -p "$output"
    go build -mod=readonly -o "$output/visomi-stack" .
    ;;
  *)
    echo "Unknown Linux app target: $target" >&2
    exit 1
    ;;
esac
