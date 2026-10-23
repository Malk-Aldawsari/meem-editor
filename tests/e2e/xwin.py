"""أدوات نافذة X للاختبار: العثور على نافذة المحرر، وإرسال طلب الإغلاق (كزر ✕)."""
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
