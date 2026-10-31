#!/bin/bash
# خادم العرض الافتراضي لاختبارات الواجهة (القاعدة في docs/agent-rules.md): كل نافذة ونقرة ولقطة في الاختبارات
# تجري عليه وحده، داخل حاوية، لا على شاشة المستخدم.
#
#   tests/e2e/xserver.sh start    يشغّله إن لم يكن يعمل ويطبع قيمة DISPLAY (127.0.0.1:99)
#   tests/e2e/xserver.sh stop     يوقفه
#   tests/e2e/xserver.sh display  يطبع قيمة DISPLAY فقط
#   tests/e2e/xserver.sh socket-dir  مجلد مقبس يونكس للخادم على المضيف (X99)
HERE="$(cd "$(dirname "$0")" && pwd)"
NAME=mce-xserver; IMAGE=localhost/mce-xserver; PORT=6099; SHOWN=127.0.0.1:99
# مقبس يونكس للخادم في مجلد على المضيف: حاوية بلا شبكة (--network=none) تصل إليه به وحده (verify-offline.sh)
X11_DIR="${MCE_X11_DIR:-$HOME/.cache/mce-e2e/x11}"
case "${1:-start}" in
  display) echo "$SHOWN" ;;
  socket-dir) echo "$X11_DIR" ;;
  stop) podman rm -f "$NAME" >/dev/null 2>&1; echo stopped ;;
  start)
    if ! podman image exists "$IMAGE"; then
      podman build -q -t "$IMAGE" -f "$HERE/xserver/Containerfile" "$HERE/xserver" >/dev/null || { echo "تعذّر بناء صورة خادم العرض" >&2; exit 1; }
    fi
    if [ "$(podman inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ]; then
      podman rm -f "$NAME" >/dev/null 2>&1
      # TCP على 127.0.0.1 للمضيف (المحرر في وضع التطوير)، ومقبس في مجلد مشترك لحاويات التطبيق المثبَّت
      mkdir -p "$X11_DIR"
      podman run -d --name "$NAME" -p 127.0.0.1:$PORT:$PORT -v "$X11_DIR":/tmp/.X11-unix "$IMAGE" >/dev/null || { echo "تعذّر تشغيل خادم العرض" >&2; exit 1; }
    fi
    for _ in $(seq 1 50); do
      if DISPLAY=$SHOWN /usr/bin/python3 -c 'from Xlib import display; display.Display()' 2>/dev/null; then echo "$SHOWN"; exit 0; fi
      sleep 0.2
    done
    echo "خادم العرض لم يستجب" >&2; exit 1 ;;
esac
