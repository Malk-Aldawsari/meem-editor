"""أيقونة نافذة المحرر كما يراها مدير النوافذ وشريط المهام (الخاصية _NET_WM_ICON)، تُحفظ صورة PNG.

    python3 xicon.py ملف.png      يطبع مقاسات الأيقونات في الخاصية ويحفظ أكبرها

خادم العرض الافتراضي للاختبارات وحده (docs/agent-rules.md). لا شريط مهام في Xvfb، فهذه الخاصية هي ما يعرضه أي شريط.
"""
import os
import subprocess
import sys

if not os.environ.get("DISPLAY", "").startswith("127.0.0.1:"):
    print("REFUSED: DISPLAY ليس خادم العرض الافتراضي للاختبارات (tests/e2e/xserver.sh)؛ لا يُمسّ سطح مكتب المستخدم")
    raise SystemExit(3)
from Xlib import X, display

d = display.Display()


def find(win):
    try:
        if "meem-editor" in (win.get_wm_class() or ()) and win.get_wm_protocols():
            return win
        for child in win.query_tree().children:
            found = find(child)
            if found:
                return found
    except Exception:
        pass
    return None


win = find(d.screen().root)
if win is None:
    print("NOWINDOW"); sys.exit(1)
prop = win.get_full_property(d.intern_atom("_NET_WM_ICON"), X.AnyPropertyType)
if prop is None or not len(prop.value):
    print("NOICON: النافذة لا تعلن أيقونة (_NET_WM_ICON)"); sys.exit(2)
data = list(prop.value)
icons, i = [], 0
while i + 2 <= len(data):
    w, h = data[i], data[i + 1]
    icons.append((w, h, data[i + 2:i + 2 + w * h]))
    i += 2 + w * h
print("ICONS", " ".join(f"{w}x{h}" for w, h, _ in icons))
w, h, pixels = max(icons, key=lambda t: t[0] * t[1])
rgba = bytearray()
for p in pixels:  # ARGB في كل عدد
    rgba += bytes(((p >> 16) & 255, (p >> 8) & 255, p & 255, (p >> 24) & 255))
subprocess.run(["convert", "-size", f"{w}x{h}", "-depth", "8", "rgba:-", sys.argv[1]], input=bytes(rgba), check=True)
print("SAVED", sys.argv[1], f"{w}x{h}")
