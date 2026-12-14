#!/usr/bin/env python3
"""Black-box check of the app's three screens on a running emulator or test phone (it clears the app's data).

    ADB="adb -s emulator-5554" python3 check_ui.py [screenshot-directory]

The device must use English. Exit code 0 means every check passed.
"""
import os
import re
import shlex
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ADB = shlex.split(os.environ.get("ADB", "adb"))
PACKAGE = "com.vibelight.host"
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
failures = []


def adb(*args):
    return subprocess.run(ADB + list(args), check=True, capture_output=True, timeout=120).stdout


def text_of(*args):
    return adb(*args).decode(errors="replace")


WIDTH, HEIGHT = map(int, re.findall(r"(\d+)x(\d+)", text_of("shell", "wm", "size"))[-1])
DENSITY = int(re.findall(r"(\d+)", text_of("shell", "wm", "density"))[-1]) / 160


class Node:
    def __init__(self, element):
        self.text = element.get("text") or element.get("content-desc") or ""
        self.kind = element.get("class", "").rsplit(".", 1)[-1]
        self.clickable = element.get("clickable") == "true"
        self.x1, self.y1, self.x2, self.y2 = map(int, re.findall(r"-?\d+", element.get("bounds")))

    def centre(self):
        return (self.x1 + self.x2) // 2, (self.y1 + self.y2) // 2


def screen():
    for _ in range(5):
        try:
            adb("shell", "uiautomator", "dump", "/sdcard/ui.xml")
            tree = ET.fromstring(text_of("exec-out", "cat", "/sdcard/ui.xml"))
            found = [Node(e) for e in tree.iter("node") if e.get("package") == PACKAGE]
            if found:
                return found
        except (subprocess.CalledProcessError, ET.ParseError):
            pass
        time.sleep(2)
    raise SystemExit("The app is not on screen")


def check(condition, message):
    if not condition:
        failures.append(message)
        print("FAIL", message)


def find(nodes, pattern, clickable=None):
    for node in nodes:
        if re.fullmatch(pattern, node.text) and (clickable is None or node.clickable == clickable):
            return node
    return None


def tap(nodes, pattern):
    node = find(nodes, pattern)
    check(node is not None, f"nothing to tap: {pattern}")
    if node:
        adb("shell", "input", "tap", *map(str, node.centre()))
        time.sleep(2)
    return screen()


def common(nodes, name, title):
    # A row cut by the edge of the scrolling area reports only its visible part.
    scroll = next((n for n in nodes if n.kind == "ScrollView"), None)
    for node in nodes:
        cut = scroll is not None and node is not scroll and (node.y2 >= scroll.y2 or node.y1 <= scroll.y1)
        if node.clickable and not cut:
            width, height = (node.x2 - node.x1) / DENSITY, (node.y2 - node.y1) / DENSITY
            check(width >= 47.5 and height >= 47.5, f"{name}: touch area {width:.0f}x{height:.0f}dp of '{node.text or node.kind}'")
        check(node.x1 >= 0 and node.x2 <= WIDTH, f"{name}: '{node.text}' leaves the screen")
    for label in ("Home", "Apps", "TVs and settings"):
        item = [n for n in nodes if n.text == label and n.centre()[1] > HEIGHT * 0.85]
        check(bool(item), f"{name}: '{label}' is not in a bottom navigation bar")
    check(any(n.text == title and n.centre()[1] < HEIGHT * 0.3 for n in nodes), f"{name}: no screen title '{title}'")
    brand = next((n for n in nodes if n.text == "VibeLight Host" and n.y1 < HEIGHT * 0.3), None)
    check(brand is not None and any(n.kind == "ImageView" and n.x2 <= brand.x1 and n.y1 < brand.y2 and n.y2 > brand.y1
                                    for n in nodes), f"{name}: no app icon left of the app name")
    if SHOTS:
        os.makedirs(SHOTS, exist_ok=True)
        with open(os.path.join(SHOTS, name + ".png"), "wb") as out:
            out.write(adb("exec-out", "screencap", "-p"))


adb("shell", "pm", "clear", PACKAGE)
adb("shell", "am", "start", "-W", "-n", PACKAGE + "/.MainActivity")
time.sleep(3)

# A new install opens on pairing, with one obvious action.
nodes = screen()
common(nodes, "tvs-closed", "TVs and settings")
check(find(nodes, "Pair a TV") is not None, "pairing: no heading 'Pair a TV'")
check(find(nodes, "Address for the TV") is not None, "pairing: the address is not labelled")
nodes = tap(nodes, "Pair TV")
common(nodes, "tvs-waiting", "TVs and settings")
check(find(nodes, r"Waiting for the TV · \d+:\d\d") is not None, "pairing: no countdown heading while waiting")
check(any("Find PCs" in n.text for n in nodes), "pairing: does not say what to do on the TV")
# The TV asks to compare a SHA-256 before the code: the phone has to show the same one, in the same groups.
check(find(nodes, r"([0-9a-f]{4}\s){15}[0-9a-f]{4}") is not None, "pairing: the phone does not show the SHA-256 the TV asks to compare")
nodes = tap(nodes, "Cancel")
check(find(nodes, "Pair a TV") is not None, "pairing: Cancel did not close the window")

nodes = tap(nodes, "Home")
common(nodes, "home", "Home")
check(find(nodes, r".*Host stopped") is not None, "home: no host status")
check(find(nodes, "Start host") is not None, "home: no start action")
check(find(nodes, "Screen capture") is not None, "home: no screen capture card")

nodes = tap(nodes, "Apps")
common(nodes, "apps", "Apps")
check(find(nodes, "Search apps") is not None, "apps: no search field")
for chip in ("All", "Games", "On the TV"):
    check(find(nodes, chip) is not None, f"apps: no filter '{chip}'")
check(any(n.kind == "CheckBox" for n in nodes), "apps: no app can be switched on")

# With the keyboard open the list needs the room: the navigation bar steps aside, then comes back.
nodes = tap(nodes, "Search apps")
check(find(nodes, "Home") is None, "apps: the navigation bar stays above the keyboard")
adb("shell", "input", "keyevent", "4")
time.sleep(2)
nodes = screen()
check(find(nodes, "Home") is not None, "apps: the navigation bar does not return after the keyboard closes")
nodes = tap(nodes, "Games")
check(any(n.kind == "CheckBox" for n in nodes) or find(nodes, "No app matches the search.") is not None,
      "apps: an empty list gives no explanation")

print("PASS" if not failures else f"{len(failures)} failure(s)")
sys.exit(1 if failures else 0)
