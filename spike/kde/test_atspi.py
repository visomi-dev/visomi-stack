"""Drive the synthetic PIN flow through the session's AT-SPI bus."""

import json
from pathlib import Path
import sys
import time

import pyatspi
from gi.repository import Atspi, GLib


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


def find_app(pid):
    desktop = pyatspi.Registry.getDesktop(0)
    if desktop is not None:
        for app in desktop:
            if app is not None and app.get_process_id() == pid:
                return app
    return None


def dump_accessible_tree(app, *, max_depth=20, max_nodes=200):
    print(f"AT-SPI application tree (max depth {max_depth}, max nodes {max_nodes})", flush=True)
    if app is None:
        print("  Application unavailable on AT-SPI", flush=True)
        return

    # Refresh cached interfaces for the diagnostic snapshot.
    app.clear_cache()
    nodes_seen = 0

    def visit(node, depth):
        nonlocal nodes_seen
        nodes_seen += 1
        indent = "  " * depth
        if node is None:
            print(f"{indent}<missing accessible>", flush=True)
            return

        try:
            states = node.get_state_set().get_states()
            state_names = [state.value_nick for state in states]
            if Atspi.StateType.DEFUNCT in states:
                print(f"{indent}<defunct accessible> states={state_names}", flush=True)
                return
            role = node.get_role_name()
            name = node.get_name()
            child_count = node.get_child_count()
            interfaces = node.get_interfaces()
        except GLib.Error as error:
            print(f"{indent}<unavailable accessible: {error}>", flush=True)
            return

        print(
            f"{indent}{role} name={name!r} states={state_names} "
            f"children={child_count} interfaces={interfaces}",
            flush=True,
        )
        if depth == max_depth and child_count > 0:
            print(f"{indent}  <depth limit reached>", flush=True)
            return

        for index in range(child_count):
            if nodes_seen >= max_nodes:
                return
            try:
                child = node.get_child_at_index(index)
            except GLib.Error as error:
                nodes_seen += 1
                print(f"{indent}  <child {index} unavailable: {error}>", flush=True)
            else:
                visit(child, depth + 1)

    visit(app, 0)
    if nodes_seen >= max_nodes:
        print("<node limit reached>", flush=True)


def event_in(log_file, event):
    for line in log_file.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith('{"event":'):
            message = json.loads(line)
            if message.get("event") == event:
                return message
    return None


def check_pin_flow(app, log_file):
    field = wait_for(
        "Synthetic PIN password field",
        lambda: find_named(app, "Synthetic PIN", Atspi.Role.PASSWORD_TEXT),
    )
    button = wait_for(
        "Submit PIN button",
        lambda: find_named(app, "Submit PIN", pyatspi.ROLE_PUSH_BUTTON),
    )
    row_name = "Accepted submission 1"
    if find_named(app, row_name) or event_in(log_file, "pin_round_trip"):
        raise AssertionError("Submission evidence already exists before the button press")

    # Qt Quick handles SetTextContents via Qt's AT-SPI fallback but does not advertise
    # EditableText on this item, so call the libatspi method directly on the accessible.
    pin = "2468"
    if not Atspi.EditableText.set_text_contents(field, pin):
        raise AssertionError("AT-SPI could not set the synthetic PIN")
    if Atspi.Text.get_character_count(field) != len(pin):
        raise AssertionError("AT-SPI password field did not report the expected character count after writing")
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


def main(pid, log_file):
    Atspi.set_timeout(1000, 3000)
    app = None
    try:
        platform = wait_for("Qt platform report", lambda: event_in(log_file, "qt_platform"))
        if platform.get("platform") != "wayland":
            raise AssertionError(f"Expected Qt platform 'wayland', got {platform!r}")
        print("Qt reported wayland", flush=True)

        app = wait_for("spike application on AT-SPI", lambda: find_app(pid))
        check_pin_flow(app, log_file)
    except (TimeoutError, AssertionError):
        try:
            dump_accessible_tree(app if app is not None else find_app(pid))
        except Exception as error:
            print(f"Could not dump AT-SPI application tree: {error}", flush=True)
        raise


if __name__ == "__main__":
    main(int(sys.argv[1]), Path(sys.argv[2]))
