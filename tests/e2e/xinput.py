"""تجربة الطرفية: إدخال حقيقي إلى نافذة المحرر عبر XTEST (ضغطات مفاتيح وسحب بالفأرة)، كما يفعل المستخدم.

  xinput.py key ctrl+shift+c        xinput.py drag x1 y1 x2 y2   (إحداثيات داخل النافذة)

لا يُرسل شيء إلا بعد أن تصير نافذة المحرر هي النافذة ذات التركيز، كي لا تذهب الضغطات إلى نافذة أخرى.
"""
import sys
import time

from Xlib import X, XK, display
from Xlib.ext import xtest

d = display.Display()


def find(win, title):
    try:
        if win.get_wm_name() == title and win.get_wm_protocols():
            return win
        for child in win.query_tree().children:
            found = find(child, title)
            if found:
                return found
    except Exception:  # noqa: BLE001
        pass
    return None


win = find(d.screen().root, "my-code-editor")
if win is None:
    print("NOWINDOW")
    sys.exit(1)
win.configure(stack_mode=X.Above)
win.set_input_focus(X.RevertToParent, X.CurrentTime)
d.sync()
time.sleep(0.15)
focus = d.get_input_focus().focus
if not hasattr(focus, "id") or focus.id != win.id:
    print("NOFOCUS")
    sys.exit(1)

MODS = {"ctrl": XK.XK_Control_L, "shift": XK.XK_Shift_L, "alt": XK.XK_Alt_L}


def tap(code, press):
    xtest.fake_input(d, X.KeyPress if press else X.KeyRelease, code)
    d.sync()
    time.sleep(0.03)


if sys.argv[1] == "key":
    parts = sys.argv[2].lower().split("+")
    mods = [d.keysym_to_keycode(MODS[p]) for p in parts[:-1]]
    key = d.keysym_to_keycode(XK.string_to_keysym(parts[-1]) or XK.string_to_keysym(parts[-1].capitalize()))
    for m in mods:
        tap(m, True)
    tap(key, True)
    tap(key, False)
    for m in reversed(mods):
        tap(m, False)
    print("KEY", sys.argv[2])
elif sys.argv[1] == "drag":
    x1, y1, x2, y2 = (int(float(v)) for v in sys.argv[2:6])
    origin = win.translate_coords(d.screen().root, 0, 0)
    ox, oy = -origin.x, -origin.y
    steps = 12
    xtest.fake_input(d, X.MotionNotify, x=ox + x1, y=oy + y1)
    d.sync()
    time.sleep(0.1)
    xtest.fake_input(d, X.ButtonPress, 1)
    d.sync()
    for i in range(1, steps + 1):
        xtest.fake_input(d, X.MotionNotify, x=ox + x1 + (x2 - x1) * i // steps, y=oy + y1 + (y2 - y1) * i // steps)
        d.sync()
        time.sleep(0.03)
    xtest.fake_input(d, X.ButtonRelease, 1)
    d.sync()
    print("DRAG", x1, y1, x2, y2)
