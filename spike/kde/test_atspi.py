"""Drive the synthetic PIN flow through the session's AT-SPI bus."""

import json
from pathlib import Path
import sys
import time

import pyatspi
from gi.repository import Atspi


def wait_for(label, probe, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = probe()
        if result:
            return result
        time.sleep(0.1)
    raise TimeoutError(f"Timed out waiting for {label}")


def find_named(node, name, role=None):
    if node.name == name and (role is None or node.getRole() == role):
        if node.getState().contains(pyatspi.STATE_SHOWING):
            return node
    for child in node:
        result = find_named(child, name, role)
        if result is not None:
            return result
    return None


def event_in(log_file, event):
    for line in log_file.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith('{"event":'):
            message = json.loads(line)
            if message.get("event") == event:
                return message
    return None


def main(pid, log_file):
    Atspi.set_timeout(1000, 3000)
    platform = wait_for("Qt platform report", lambda: event_in(log_file, "qt_platform"))
    if platform.get("platform") != "wayland":
        raise AssertionError(f"Expected Qt platform 'wayland', got {platform!r}")
    print("Qt reported wayland", flush=True)

    desktop = pyatspi.Registry.getDesktop(0)

    def find_app():
        for app in desktop:
            if app.get_process_id() == pid:
                return app
        return None

    app = wait_for("spike application on AT-SPI", find_app)
    field = wait_for("Synthetic PIN field", lambda: find_named(app, "Synthetic PIN"))
    button = wait_for(
        "Submit PIN button",
        lambda: find_named(app, "Submit PIN", pyatspi.ROLE_PUSH_BUTTON),
    )
    row_name = "Accepted submission 1"
    if find_named(app, row_name) or event_in(log_file, "pin_round_trip"):
        raise AssertionError("Submission evidence already exists before the button press")

    # Qt Quick handles SetTextContents via Qt's AT-SPI fallback but does not advertise
    # EditableText on this item, so call the libatspi method directly on the accessible.
    if not Atspi.EditableText.set_text_contents(field, "2468"):
        raise AssertionError("AT-SPI could not set the synthetic PIN")
    actions = button.queryAction()
    for index in range(actions.nActions):
        if actions.getName(index).casefold() == "press":
            if not actions.doAction(index):
                raise AssertionError("AT-SPI could not press Submit PIN")
            break
    else:
        raise AssertionError("Submit PIN has no AT-SPI press action")

    wait_for(
        "new accessible list row",
        lambda: find_named(app, row_name, pyatspi.ROLE_LIST_ITEM),
    )
    wait_for("accessible result label", lambda: find_named(app, "PIN accepted (1)"))
    success = wait_for("Go round-trip marker", lambda: event_in(log_file, "pin_round_trip"))
    if success.get("status") != "ok":
        raise AssertionError(f"Unexpected round-trip marker {success!r}")
    print("AT-SPI observed the new row and result label, and Go acknowledged the round trip")


if __name__ == "__main__":
    main(int(sys.argv[1]), Path(sys.argv[2]))
