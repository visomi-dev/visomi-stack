#!/usr/bin/env bash
set -euo pipefail

desktop=$1
artifacts=$2

if [[ $desktop == plasma && -z ${DISPLAY:-} ]]; then
    exec xvfb-run -a -s '-screen 0 1280x800x24 -nolisten tcp' \
        -e "$artifacts/xvfb.log" bash "$0" "$@"
fi

export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d "$HOME/runtime.XXXXXX")
export XDG_SESSION_TYPE=wayland
export LIBGL_ALWAYS_SOFTWARE=1
capture_display=${DISPLAY:-}
unset DISPLAY WAYLAND_DISPLAY
wayland_socket=wayland-0

# D-Bus is already running and needs the session environment for services such as AT-SPI.
WAYLAND_DISPLAY=$wayland_socket dbus-update-activation-environment \
    XDG_RUNTIME_DIR XDG_SESSION_TYPE WAYLAND_DISPLAY

pids=()
cleanup() {
    if ((${#pids[@]})); then
        kill "${pids[@]}" 2>/dev/null || true
        wait || true
    fi
}
trap cleanup EXIT

wait_for() {
    local deadline=$((SECONDS + $1)) description=$2
    shift 2
    until "$@"; do
        if ((SECONDS >= deadline)); then
            echo "Timed out waiting for $description" >&2
            return 1
        fi
        sleep 0.2
    done
}

compositor_ready() {
    local status=1
    if kill -0 "$compositor_pid" 2>/dev/null &&
        timeout 2s wayland-info >"$artifacts/wayland.log" 2>&1; then
        status=0
    fi
    if ! kill -0 "$compositor_pid" 2>/dev/null; then
        echo 'Wayland compositor exited before it was ready' >&2
        cat "$artifacts/compositor.log"
        exit 1
    fi
    return "$status"
}

dbus_has_name() {
    [[ $(gdbus call --session --timeout 2 --dest org.freedesktop.DBus \
        --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner \
        "$1") == '(true,)' ]]
}

case "$desktop" in
    plasma)
        echo 'kwin_wayland nested on Xvfb' >"$artifacts/session.log"
        export XDG_CURRENT_DESKTOP=KDE
        KWIN_COMPOSE=Q kwin_wayland --x11-display "$capture_display" \
            --socket "$wayland_socket" --no-lockscreen --width 1280 --height 800 \
            >"$artifacts/compositor.log" 2>&1 &
        ;;
    xfce)
        echo 'xfce4-session on labwc with the wlroots headless backend' >"$artifacts/session.log"
        export XDG_CURRENT_DESKTOP=XFCE GDK_BACKEND=wayland
        WLR_BACKENDS=headless WLR_HEADLESS_OUTPUTS=1 WLR_RENDERER=pixman \
            labwc --session xfce4-session >"$artifacts/compositor.log" 2>&1 &
        ;;
    *)
        echo "Unknown session $desktop" >&2
        exit 2
        ;;
esac
compositor_pid=$!
pids+=("$compositor_pid")

export WAYLAND_DISPLAY=$wayland_socket QT_QPA_PLATFORM=wayland QT_QUICK_BACKEND=software
wait_for 25 'the Wayland compositor' compositor_ready

if [[ $desktop == plasma ]]; then
    plasmashell >"$artifacts/plasmashell.log" 2>&1 &
    pids+=("$!")
    if wait_for 15 'plasmashell on the session bus' dbus_has_name org.kde.plasmashell; then
        echo 'plasmashell registered on D-Bus' >>"$artifacts/session.log"
    else
        echo 'plasmashell readiness not verified. Continuing with kwin_wayland.' >>"$artifacts/session.log"
    fi
else
    wait_for 25 'xfce4-session on the session bus' dbus_has_name org.xfce.SessionManager
    echo 'xfce4-session registered on D-Bus' >>"$artifacts/session.log"
fi

# Request toolkit accessibility on the session bus before Qt starts.
echo 'AT-SPI status before requesting toolkit accessibility' >>"$artifacts/session.log"
gdbus call --session --timeout 10 --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.GetAll org.a11y.Status >>"$artifacts/session.log"
gdbus call --session --timeout 10 --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>' >/dev/null
echo 'Set org.a11y.Status.IsEnabled to true before app launch' >>"$artifacts/session.log"
gdbus call --session --timeout 10 --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.a11y.Bus.GetAddress >/dev/null
QT_QUICK_CONTROLS_STYLE=Basic \
    ./vis-683 >"$artifacts/app.log" 2>&1 &
app_pid=$!
pids+=("$app_pid")

test_status=0
timeout 85s /usr/bin/python3 test_atspi.py "$app_pid" "$artifacts/app.log" \
    >"$artifacts/atspi.log" 2>&1 || test_status=$?
cat "$artifacts/atspi.log"

capture_status=0
if [[ $desktop == plasma ]]; then
    if dbus_has_name org.kde.plasmashell; then
        echo 'plasmashell was present at capture' >>"$artifacts/session.log"
    fi
    timeout 15s env DISPLAY="$capture_display" magick import -window root "$artifacts/session.png" \
        >"$artifacts/screenshot.log" 2>&1 || capture_status=$?
else
    timeout 15s grim "$artifacts/session.png" >"$artifacts/screenshot.log" 2>&1 || capture_status=$?
fi
if ((test_status)); then
    exit "$test_status"
fi
kill -0 "$compositor_pid" "$app_pid"
if [[ $desktop == xfce ]] && ! dbus_has_name org.xfce.SessionManager; then
    echo 'xfce4-session left the session bus during the test' >&2
    exit 1
fi
if ((capture_status)) || [[ ! -s $artifacts/session.png ]]; then
    echo 'Session screenshot failed' >&2
    exit 1
fi
