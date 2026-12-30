#!/bin/sh
set -eu

mode=${1:?expected a CI selection mode}
shift
workflow=.github/workflows/ci.yml
selector=tools/checks/native-platforms.sh

if [ "$mode" = full ]; then
  set --
else
  if [ "$#" -eq 0 ]; then
    shared_changes=$(git diff --name-only --no-renames "${NX_BASE:?}...${NX_HEAD:?}" -- "$workflow" "$selector")
    set -- --affected
  else
    # Preview the same policy against explicit files, using Nx's affected graph.
    shared_changes=
    for file do
      case "$file" in
        "$workflow"|"$selector") shared_changes=$file ;;
      esac
    done
    files=$(IFS=,; printf '%s' "$*")
    set -- --affected --files "$files"
  fi
  if [ -n "$shared_changes" ]; then
    set --
  fi
fi

platforms=
for platform in android apple linux windows; do
  projects=$(pnpm nx show projects "$@" -p "tag:platform:$platform" --json)
  count=$(printf '%s\n' "$projects" | jq -e 'length')
  if [ "$count" -gt 0 ]; then
    platforms="$platforms${platforms:+,}\"$platform\""
  fi
done
printf '[%s]\n' "$platforms"
