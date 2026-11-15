"""أدوات نافذة X للاختبار: العثور على نافذة المحرر، وإرسال طلب الإغلاق (كزر ✕)، وإبعاد المؤشر قبل اللقطة.

  xwin.py id | resize W H | close | unhover
"""
import sys

# القاعدة (docs/agent-rules.md): لا إدخال ولا لقطات ولا تحكم بنوافذ إلا على خادم العرض الافتراضي للاختبارات.
import os
if not os.environ.get("DISPLAY", "").startswith("127.0.0.1:"):
    print("REFUSED: DISPLAY ليس خادم العرض الافتراضي للاختبارات (tests/e2e/xserver.sh)؛ لا يُمسّ سطح مكتب المستخدم")
    raise SystemExit(3)
from Xlib import X, display, protocol

d = display.Display()

def find(win, title):
    try:
        # باسم البرنامج في WM_CLASS (عنوان النافذة «محرر ميم» عربي، وقد لا يُكتب في WM_NAME القديم)
        cls = win.get_wm_class() or ()
        if (title in cls or win.get_wm_name() == title) and win.get_wm_protocols():
            return win
        for child in win.query_tree().children:
            found = find(child, title)
            if found:
                return found
    except Exception:
        pass
    return None

win = find(d.screen().root, "meem-editor")
if win is None:
    print("NOWINDOW"); sys.exit(1)
if sys.argv[1] == "id":
    print(hex(win.id))
elif sys.argv[1] == "resize":
    win.configure(width=int(sys.argv[2]), height=int(sys.argv[3]))
    d.flush()
    print("RESIZED", sys.argv[2], sys.argv[3])
elif sys.argv[1] == "close":
    ev = protocol.event.ClientMessage(
        window=win, client_type=d.intern_atom("WM_PROTOCOLS"),
        data=(32, [d.intern_atom("WM_DELETE_WINDOW"), X.CurrentTime, 0, 0, 0]))
    win.send_event(ev, event_mask=X.NoEventMask)
    d.flush()
    print("CLOSE-SENT", hex(win.id))
elif sys.argv[1] == "unhover":
    # قبل اللقطة: المؤشر خارج نافذة المحرر، وتُنتظر تلميحات GTK (title) حتى تُغلق. التلميح نافذة مستقلة فوق المحرر،
    # و«import -window» يقرأ ما تغطيه من نافذة المحرر أسود (XGetImage بلا backing store)، فتظهر مستطيلات سوداء.
    import time
    from Xlib.ext import xtest
    root = d.screen().root
    screen_w, screen_h = d.screen().width_in_pixels, d.screen().height_in_pixels
    origin = win.translate_coords(root, 0, 0)
    ax, ay = -origin.x, -origin.y
    geo = win.get_geometry()
    candidates = [(ax + geo.width + 8, ay + 8), (ax + 8, ay + geo.height + 8), (ax - 8, ay - 8), (screen_w - 1, screen_h - 1)]
    x, y = next(((cx, cy) for cx, cy in candidates
                 if 0 <= cx < screen_w and 0 <= cy < screen_h
                 and not (ax <= cx < ax + geo.width and ay <= cy < ay + geo.height)), (screen_w - 1, screen_h - 1))
    xtest.fake_input(d, X.MotionNotify, x=x, y=y)
    d.sync()
    tip = d.intern_atom("_NET_WM_WINDOW_TYPE_TOOLTIP")
    kind = d.intern_atom("_NET_WM_WINDOW_TYPE")

    def tooltips():
        count = 0
        for child in root.query_tree().children:
            try:
                if child.get_attributes().map_state != X.IsViewable:
                    continue
                prop = child.get_full_property(kind, X.AnyPropertyType)
                if prop and tip in prop.value:
                    count += 1
            except Exception:  # noqa: BLE001
                pass
        return count

    left = tooltips()
    for _ in range(25):
        if left == 0:
            break
        time.sleep(0.08)
        left = tooltips()
    print("UNHOVER", x, y, f"tooltips={left}")
