#!/bin/sh
set -eu

for tool in labwc dbus-run-session dbus-update-activation-environment gdbus wayland-info timeout; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "$tool is required for linux-app-e2e:e2e." >&2
    exit 1
  fi
done

if [ "$(id -u)" = 0 ]; then
  # The CI container provisions an unprivileged compositor user.
  exec runuser -u native-e2e -- dbus-run-session -- sh run-session.sh
fi
exec dbus-run-session -- sh run-session.sh
