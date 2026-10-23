"""تجربة الطرفية: إدخال حقيقي إلى نافذة المحرر عبر XTEST (ضغطات مفاتيح وسحب بالفأرة)، كما يفعل المستخدم.

  xinput.py key ctrl+shift+c        xinput.py drag x1 y1 x2 y2        xinput.py click x y [2]   (إحداثيات داخل النافذة)

لا يُرسل شيء إلا بعد أن تصير نافذة المحرر هي النافذة ذات التركيز، كي لا تذهب الضغطات إلى نافذة أخرى.
"""
import sys
import time

# القاعدة (docs/agent-rules.md): لا إدخال ولا لقطات ولا تحكم بنوافذ إلا على خادم العرض الافتراضي للاختبارات.
import os
if not os.environ.get("DISPLAY", "").startswith("127.0.0.1:"):
    print("REFUSED: DISPLAY ليس خادم العرض الافتراضي للاختبارات (tests/e2e/xserver.sh)؛ لا يُمسّ سطح مكتب المستخدم")
    raise SystemExit(3)

from Xlib import X, XK, display, protocol
from Xlib.ext import xtest

d = display.Display()


# نافذة المحرر باسم برنامجه في WM_CLASS (عنوانها «محرر ميم» عربي، وقد لا يُكتب في WM_NAME القديم)
APP = "meem-editor"


def find(win, title):
    try:
        cls = win.get_wm_class() or ()
        if (title in cls or win.get_wm_name() == title) and win.get_wm_protocols():
            return win
        for child in win.query_tree().children:
            found = find(child, title)
            if found:
                return found
    except Exception:  # noqa: BLE001
        pass
    return None


win = find(d.screen().root, APP)
if win is None:
    print("NOWINDOW")
    sys.exit(1)
root = d.screen().root
ACTIVE = d.intern_atom("_NET_ACTIVE_WINDOW")


def active_id():
    prop = root.get_full_property(ACTIVE, X.AnyPropertyType)
    return prop.value[0] if prop and len(prop.value) else None


def is_ours(window_id):
    """النافذة النشطة هي نافذة المحرر أو إطارها/ابنها (مدير النوافذ قد يبلّغ بأيٍّ منها)."""
    if window_id is None:
        return False
    if window_id == win.id:
        return True
    try:
        node = d.create_resource_object("window", window_id)
        return find(node, APP) is not None
    except Exception:  # noqa: BLE001
        return False


# تفعيل النافذة كما يطلبه شريط المهام (مدير النوافذ يمنع سرقة التركيز بـ set_input_focus وحدها)
for _ in range(3):
    if is_ours(active_id()):
        break
    event = protocol.event.ClientMessage(window=win, client_type=ACTIVE, data=(32, [2, X.CurrentTime, 0, 0, 0]))
    root.send_event(event, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
    d.sync()
    time.sleep(0.35)
if not is_ours(active_id()):
    print("NOFOCUS")
    sys.exit(1)
win.set_input_focus(X.RevertToParent, X.CurrentTime)
d.sync()
time.sleep(0.15)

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
elif sys.argv[1] == "codes":
    # codes "sghl lvpfh": يضغط المفاتيح الفيزيائية التي تحمل هذه الأحرف في تخطيط US (رموز evdev ثابتة)، أياً كان
    # التخطيط المفعّل: بالتخطيط العربي يعطي s «س» و h «ا». هكذا يُختبر التخطيط نفسه لا تحويل نص إلى مفاتيح.
    rows = {"qwertyuiop": 24, "asdfghjkl": 38, "zxcvbnm": 52}
    keycode = {ch: start + i for row, start in rows.items() for i, ch in enumerate(row)}
    keycode[" "] = 65
    for ch in sys.argv[2]:
        tap(keycode[ch], True)
        tap(keycode[ch], False)
        time.sleep(0.05)
    print("CODES", sys.argv[2])
elif sys.argv[1] == "click":
    # click x y [عدد النقرات]: نقرة (أو نقر مزدوج) بفأرة حقيقية عند إحداثيات داخل النافذة
    x, y = int(float(sys.argv[2])), int(float(sys.argv[3]))
    count = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    origin = win.translate_coords(d.screen().root, 0, 0)
    xtest.fake_input(d, X.MotionNotify, x=-origin.x + x, y=-origin.y + y)
    d.sync()
    time.sleep(0.12)
    for _ in range(count):
        xtest.fake_input(d, X.ButtonPress, 1)
        d.sync()
        time.sleep(0.04)
        xtest.fake_input(d, X.ButtonRelease, 1)
        d.sync()
        time.sleep(0.09)
    print("CLICK", x, y, count)
elif sys.argv[1] == "move":
    # move x y: تحريك مؤشر الفأرة الحقيقي (للمرور فوق عنصر)، على خطوتين كي يصل حدث حركة داخل النافذة
    x, y = int(float(sys.argv[2])), int(float(sys.argv[3]))
    origin = win.translate_coords(d.screen().root, 0, 0)
    for dx in (-6, -3, 0):
        xtest.fake_input(d, X.MotionNotify, x=-origin.x + x + dx, y=-origin.y + y)
        d.sync()
        time.sleep(0.06)
    print("MOVE", x, y)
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
