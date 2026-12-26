"""Check the packaged app's native menu and clipboard on the smoke job's private X server.

Usage:
  x11-interaction.py --linux-notice <pid> <document window> <log directory>
                                                               close the first-launch notice,
                                                               then the automatic tour
  x11-interaction.py <pid> <document window> <log directory>   menu and clipboard checks
  x11-interaction.py --keeper-quit <pid> <document window> <log directory>
                                                               a copy survives quitting the app

action.yml runs the --linux-notice form first, right after the document window appears and
before its readiness screenshot, then this script's menu and clipboard checks. The clipboard
checks type Ctrl+V, Ctrl+A and Ctrl+C, which go to the window with X focus, so the automatic
"Take the Tour" dialog, which opens by itself after the notice and takes the keyboard, is
answered in the --linux-notice step too, before them. Focusing the document before that step is
best effort: the tour can open during the focus request, and an already focused tour is answered
without first taking its focus away.

The --keeper-quit form quits the app, so action.yml runs it last, after everything else that needs
the app. On Linux a copy is only an owner on the X server, so it is gone when the app quits unless
the clipboard keeper (a copy of the app started with --chemdraft-keep-clipboard) takes it over.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import time

# The first-launch notice handling shared with toolbar-field.py, from this script's folder.
import linux_notice


class SmokeFailure(Exception):
    pass


def wait_for(check, description, seconds=20):
    deadline = time.monotonic() + seconds
    while True:
        try:
            return check()
        except SmokeFailure as error:
            if time.monotonic() >= deadline:
                raise SmokeFailure(f"{description} ({error})") from error
            time.sleep(0.5)


def check_toolbars_menu(pid, window):
    import gi

    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi, GLib

    def children(node):
        for index in range(node.get_child_count()):
            child = node.get_child_at_index(index)
            if child is not None:
                yield child

    def named_child(node, name):
        for child in children(node):
            if child.get_name() == name:
                return child
        raise SmokeFailure(f"missing {name!r} in the GTK accessibility tree")

    def menu_bar(node):
        role = node.get_role()
        if role == Atspi.Role.MENU_BAR:
            return node
        if role in (Atspi.Role.FRAME, Atspi.Role.FILLER, Atspi.Role.PANEL):
            for child in children(node):
                bar = menu_bar(child)
                if bar is not None:
                    return bar
        return None

    def check():
        try:
            desktop = Atspi.get_desktop(0)
            if desktop is None:
                raise SmokeFailure("the AT-SPI desktop is unavailable")
            app = next((child for child in children(desktop) if child.get_process_id() == pid), None)
            if app is None:
                raise SmokeFailure(f"process {pid} never registered with AT-SPI")
            # The document title follows the active tab, so find the document frame by role: it is
            # the only ChemDraft toplevel with a GTK menu bar. Palettes carry no menu bar.
            frames = [(frame, menu_bar(frame)) for frame in children(app) if frame.get_role() == Atspi.Role.FRAME]
            frames = [(frame, bar) for frame, bar in frames if bar is not None]
            if not frames:
                raise SmokeFailure("no ChemDraft frame has an accessible native menu bar")
            # Cross-check against the X window the harness found by WM_CLASS and transient state.
            x_title = subprocess.run(["xdotool", "getwindowname", window], capture_output=True,
                                     text=True, timeout=5).stdout.strip()
            matching = [(frame, bar) for frame, bar in frames if frame.get_name() == x_title]
            if len(matching) == 1:
                frames = matching
            elif len(frames) != 1:
                names = [frame.get_name() for frame, _ in frames]
                raise SmokeFailure(f"{len(frames)} frames have menu bars {names!r}; none unique for X window {x_title!r}")
            frame, bar = frames[0]
            print(f"GTK document frame: {frame.get_name()!r} (X window title {x_title!r})", flush=True)
            toolbars = named_child(named_child(bar, "View"), "Toolbars")
            entries = [row.get_name() for row in children(toolbars) if row.get_role() == Atspi.Role.CHECK_MENU_ITEM]
        except GLib.Error as error:
            raise SmokeFailure(str(error)) from error
        if not {"Main Toolbar", "Drawn Structure Settings"}.issubset(entries):
            raise SmokeFailure(f"expected Main Toolbar and Drawn Structure Settings, found {entries!r}")
        print(f"GTK View > Toolbars entries: {', '.join(entries)}", flush=True)

    Atspi.set_timeout(1000, 1000)
    wait_for(check, "View > Toolbars was not populated")


def dismiss_linux_notice(pid, logs):
    """Wait for the one-time "ChemDraft on Linux" notice, then close it with OK, as a user would.

    Every smoke launch uses a fresh profile, so ChemDraft shows the notice
    (apps/desktop/src/linuxUntestedNotice.ts). It is modal and, while open, hides the floating
    toolbars, so the checks below cannot run until it is closed. linux_notice finds it by its X
    window title on this Xvfb display or over AT-SPI, either being enough, and closes it with
    AT-SPI's click on "OK", else Escape, else a close request (all answer "OK"), never touching
    "Report an issue…". On failure it writes linux-notice-* diagnostics to logs.
    """
    def alive():
        try:
            state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except (OSError, IndexError):
            state = "gone"
        if state in ("gone", "Z", "X"):
            raise SmokeFailure(f"ChemDraft (pid {pid}) exited while the notice was awaited")

    linux_notice.dismiss_linux_notice(pid, logs, lambda owner: owner == pid, alive)


def focus_document(window):
    subprocess.run(["xdotool", "windowactivate", "--sync", window], check=True, timeout=5)


def dismiss_guided_tour(pid, window):
    """Best-effort focus the document, then answer the tour before any clipboard command.

    The native host admits the tour only while the document is focused and idle. Every smoke
    launch has a fresh profile, so the tour opens by itself after the notice and takes the
    keyboard, possibly during the focus request. If it never appears within the wait, that is
    printed and the checks go on; if it appears and does not close, this fails."""
    def alive():
        try:
            state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
        except (OSError, IndexError):
            state = "gone"
        if state in ("gone", "Z", "X"):
            raise SmokeFailure(f"ChemDraft (pid {pid}) exited while the tour was awaited")

    owns = lambda owner: owner == pid
    if linux_notice.x_titled_windows(linux_notice.TOUR_TITLE, owns):
        print(f"The automatic {linux_notice.TOUR_TITLE!r} dialog is already up; leaving its focus "
              "in place and answering it", flush=True)
    else:
        try:
            focus_document(window)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            if not linux_notice.x_titled_windows(linux_notice.TOUR_TITLE, owns):
                raise
            print(f"Best-effort document focus before the automatic tour did not complete ({error}); "
                  f"the {linux_notice.TOUR_TITLE!r} dialog is up, so answering it without retrying "
                  "focus", flush=True)
    linux_notice.dismiss_guided_tour(pid, owns, alive)


TEXT = "UTF8_STRING"
SELECTION = "application/x-chemdraft-selection+json"


def keys(*shortcuts):
    subprocess.run(["xdotool", "key", "--clearmodifiers", "--delay", "100", *shortcuts], check=True, timeout=5)


def xclip(target):
    return ["xclip", "-selection", "clipboard", "-target", target]


def read_clipboard(target):
    try:
        result = subprocess.run([*xclip(target), "-out"], capture_output=True, timeout=2)
    except subprocess.TimeoutExpired as error:
        raise SmokeFailure(f"xclip timed out reading {target}") from error
    if result.returncode:
        raise SmokeFailure(f"xclip could not read {target}: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def claim_from_host(target, data):
    # xclip forks a selection owner. Keep the owner's file descriptors off the harness log pipe.
    subprocess.run([*xclip(target), "-in"], input=data, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, check=True, timeout=5)

    def check():
        if read_clipboard(target) != data:
            raise SmokeFailure(f"the X11 clipboard still has the previous {target} bytes")

    wait_for(check, f"Host xclip did not claim the {target} clipboard", seconds=3)


def paste_from_host(target, data):
    claim_from_host(target, data)
    keys("ctrl+v")


def expect_smiles(expected, description):
    def check():
        keys("ctrl+alt+c")
        actual = read_clipboard(TEXT)
        if actual != expected:
            raise SmokeFailure(f"expected {expected!r}, read {actual[:120]!r}")

    wait_for(check, description)
    print(f"{description} passed with {expected.decode()}", flush=True)


def copy_selection(atoms):
    keys("ctrl+a")

    def check():
        keys("ctrl+c")
        data = read_clipboard(SELECTION)
        try:
            payload = json.loads(data)
            [molecule] = payload["objects"]
            if (payload["kind"] == "chemdraft-selection" and molecule["type"] == "molecule"
                    and len(molecule["atoms"]) == atoms and len(molecule["bonds"]) == atoms - 1):
                return data
        except (KeyError, TypeError, ValueError) as error:
            raise SmokeFailure(f"invalid ChemDraft selection JSON: {error}") from error
        raise SmokeFailure(f"expected one molecule with {atoms} atoms and {atoms - 1} bonds")

    return wait_for(check, "Ctrl+C did not publish the expected ChemDraft selection")


def check_clipboard(window, logs):
    focus_document(window)
    # Copy As SMILES writes different bytes from the original host text, proving the app copied.
    paste_from_host(TEXT, b"C-C-C")
    expect_smiles(b"CCC", "Host plain text → ChemDraft Paste → Copy As SMILES → host")
    propane = copy_selection(3)
    (logs / "clipboard-selection.json").write_bytes(propane)

    # Replace the app's last in-memory selection with ethane. If it falls back to that selection
    # when the host offers the captured propane JSON, the final SMILES comparison fails.
    keys("ctrl+n")
    paste_from_host(TEXT, b"C-C")
    expect_smiles(b"CC", "Paste ethane into the second document")
    copy_selection(2)
    keys("ctrl+n")
    paste_from_host(SELECTION, propane)
    expect_smiles(b"CCC", "ChemDraft selection → host xclip → ChemDraft Paste → Copy As SMILES")


PNG = "image/png"
KEEPER_FLAG = b"--chemdraft-keep-clipboard"


def is_gone(pid):
    try:
        state = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0]
    except (OSError, IndexError):
        return True
    return state in ("Z", "X")


def keeper_pids():
    """The clipboard keepers of this user: the app's executable, started with the hidden flag."""
    found = []
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            argv = (entry / "cmdline").read_bytes().split(b"\0")
            owner = entry.stat().st_uid
        except OSError:
            continue
        if len(argv) > 1 and argv[1] == KEEPER_FLAG and owner == os.getuid():
            found.append(int(entry.name))
    return found


def read_copy():
    return {target: read_clipboard(target) for target in (SELECTION, PNG)}


def settled_copy():
    """The copy with its picture, once nothing in it has changed for a second."""
    def check():
        first = read_copy()
        if not first[PNG].startswith(b"\x89PNG\r\n\x1a\n"):
            raise SmokeFailure("the copy has no PNG yet")
        time.sleep(1)
        if read_copy() != first:
            raise SmokeFailure("the copy is still changing")
        return first

    return wait_for(check, "The molecule copy did not settle with a picture")


def check_copy_survives_quit(pid, window):
    if keeper_pids():
        raise SmokeFailure("a clipboard keeper was running before the app quit")
    focus_document(window)
    keys("ctrl+n")
    paste_from_host(TEXT, b"C-C-C-C")
    copy_selection(4)
    copy = settled_copy()
    print(f"Copied a molecule: {len(copy[SELECTION])} bytes of ChemDraft selection and "
          f"{len(copy[PNG])} bytes of PNG", flush=True)

    # Linux has no Ctrl+Q: ask the window to close, as the title bar's close button does.
    linux_notice.request_close(window, "document")

    def quit_done():
        if not is_gone(pid):
            raise SmokeFailure("still running")

    wait_for(quit_done, f"ChemDraft (pid {pid}) did not quit after its close request", seconds=30)
    print("ChemDraft quit.", flush=True)

    def kept():
        if read_copy() != copy:
            raise SmokeFailure("the ChemDraft selection or the PNG changed")

    wait_for(kept, "The copy did not survive quitting ChemDraft", seconds=3)
    keepers = keeper_pids()
    if len(keepers) != 1:
        raise SmokeFailure(f"the copy is there, but expected one clipboard keeper, found {keepers}")
    print(f"The copy survived the quit, held by keeper process {keepers}.", flush=True)

    # Another program's copy must take the clipboard, and the keeper must leave.
    claim_from_host(TEXT, b"taken")

    def left():
        if keeper_pids():
            raise SmokeFailure("a keeper is still running")

    wait_for(left, "The clipboard keeper did not leave after another program copied", seconds=10)
    print("The keeper left after another copy.", flush=True)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--keeper-quit"]:
        try:
            if len(sys.argv) != 5:
                raise SmokeFailure(
                    "usage: x11-interaction.py --keeper-quit <pid> <document window> <log directory>")
            check_copy_survives_quit(int(sys.argv[2]), sys.argv[3])
        except (ValueError, OSError, subprocess.SubprocessError, SmokeFailure) as error:
            sys.exit(f"::error::Copy-survives-quit check failed: {error}")
        sys.exit(0)
    if sys.argv[1:2] == ["--linux-notice"]:
        try:
            if len(sys.argv) != 5:
                raise SmokeFailure(
                    "usage: x11-interaction.py --linux-notice <pid> <document window> <log directory>")
            dismiss_linux_notice(int(sys.argv[2]), Path(sys.argv[4]))
            dismiss_guided_tour(int(sys.argv[2]), sys.argv[3])
        except (ImportError, ValueError, OSError, subprocess.SubprocessError, SmokeFailure,
                linux_notice.NoticeFailure) as error:
            sys.exit(f"::error::Linux first-launch notice or tour check failed: {error}")
        sys.exit(0)
    try:
        check_toolbars_menu(int(sys.argv[1]), sys.argv[2])
    except (ImportError, ValueError, SmokeFailure) as error:
        sys.exit(f"::error::GTK Toolbars menu check failed: {error}")
    try:
        check_clipboard(sys.argv[2], Path(sys.argv[3]))
    except (OSError, subprocess.SubprocessError, SmokeFailure) as error:
        sys.exit(f"::error::X11 clipboard check failed: {error}")
