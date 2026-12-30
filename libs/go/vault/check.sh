#!/bin/sh
set -eu

target=${1:?expected a vault target}
if ! command -v go >/dev/null 2>&1; then
  if [ "${CI:-}" != true ] && { [ "$target" = lint ] || [ "$target" = typecheck ]; }; then
    echo "Warning: Go is unavailable. go-vault:$target was skipped and is uncached." >&2
    exit 0
  fi
  echo "Go is required for go-vault:$target." >&2
  exit 1
fi

# Toolchain provisioning belongs to the caller. Do not download one implicitly.
export GOTOOLCHAIN=local
case "$target" in
  lint)
    unformatted=$(find . -type f -name '*.go' -exec gofmt -l {} +)
    if [ -n "$unformatted" ]; then
      find . -type f -name '*.go' -exec gofmt -d {} +
      exit 1
    fi
    go vet ./...
    golangci-lint run ./...
    ;;
  typecheck)
    go build ./...
    go vet ./...
    ;;
  test)
    go test -race -count=1 ./...
    ;;
  build)
    go build -trimpath ./...
    ;;
  *)
    echo "Unknown go-vault target: $target" >&2
    exit 1
    ;;
esac
