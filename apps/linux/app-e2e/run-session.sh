#!/bin/sh
set -eu

export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d)
export XDG_SESSION_TYPE=wayland WAYLAND_DISPLAY=wayland-0
export QT_QPA_PLATFORM=wayland QT_QUICK_BACKEND=software QT_QUICK_CONTROLS_STYLE=Basic
export LIBGL_ALWAYS_SOFTWARE=1
unset DISPLAY AT_SPI_BUS_ADDRESS

compositor_pid=
app_pid=
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    for log in compositor app; do
      if [ -f "$XDG_RUNTIME_DIR/$log.log" ]; then
        cat "$XDG_RUNTIME_DIR/$log.log"
      fi
    done
  fi
  for pid in $app_pid $compositor_pid; do
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  rm -rf "$XDG_RUNTIME_DIR"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

dbus-update-activation-environment XDG_RUNTIME_DIR XDG_SESSION_TYPE WAYLAND_DISPLAY
WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=1 WLR_RENDERER=pixman \
  labwc > "$XDG_RUNTIME_DIR/compositor.log" 2>&1 &
compositor_pid=$!

for attempt in $(seq 1 25); do
  kill -0 "$compositor_pid"
  if timeout 1s wayland-info >/dev/null 2>&1; then
    break
  fi
  if [ "$attempt" -eq 25 ]; then
    echo "Timed out waiting for Labwc." >&2
    exit 1
  fi
  sleep 1
done

gdbus call --session --timeout 10 --dest org.a11y.Bus --object-path /org/a11y/bus \
  --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>' >/dev/null
gdbus call --session --timeout 10 --dest org.a11y.Bus --object-path /org/a11y/bus \
  --method org.a11y.Bus.GetAddress >/dev/null

../../../dist/apps/linux/app/visomi-stack > "$XDG_RUNTIME_DIR/app.log" 2>&1 &
app_pid=$!
timeout 45s /usr/bin/python3 test_atspi.py "$app_pid" "$XDG_RUNTIME_DIR/app.log"
kill -0 "$app_pid" "$compositor_pid"
