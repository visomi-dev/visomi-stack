"""Find the shell window and its title on the session accessibility bus."""

from pathlib import Path
import sys
import time

import pyatspi
from gi.repository import Atspi

TITLE = "Visomi Stack"


def find_title(node):
    if node is None:
        return False
    if (
        node.name == TITLE
        and node.getRole() in (pyatspi.ROLE_LABEL, pyatspi.ROLE_TEXT, Atspi.Role.STATIC)
        and node.getState().contains(pyatspi.STATE_SHOWING)
    ):
        return True
    return any(find_title(child) for child in node)


def main(pid, app_log):
    Atspi.set_timeout(1000, 3000)
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        desktop = pyatspi.Registry.getDesktop(0)
        for app in desktop:
            if app is None or app.get_process_id() != pid:
                continue
            for window in app:
                if (
                    window is not None
                    and window.name == TITLE
                    and window.getRole() in (pyatspi.ROLE_FRAME, pyatspi.ROLE_WINDOW)
                    and find_title(window)
                ):
                    platforms = [
                        line for line in app_log.read_text(encoding="utf-8").splitlines()
                        if line.startswith("Qt platform:")
                    ]
                    if platforms != ["Qt platform: wayland"]:
                        raise AssertionError(f"Expected Qt to report wayland, got {platforms!r}")
                    print("AT-SPI found the window and visible title. Qt reported wayland.")
                    return
        time.sleep(0.2)
    raise AssertionError("AT-SPI did not find the Visomi Stack window and visible title")


if __name__ == "__main__":
    main(int(sys.argv[1]), Path(sys.argv[2]))
