#!/bin/bash
# المحرر من الحزمة في حاوية بلا شبكة إطلاقاً (--network=none): يبدأ، ويشغّل مثالاً بزر التشغيل، ويبني ملفاً مستقلاً
# ويُشغَّل الناتج، كل ذلك بلا اتصال. النافذة على خادم العرض الافتراضي للاختبارات عبر مقبس يونكس وحده (المجلد الذي
# يشاركه tests/e2e/xserver.sh)، لا على شاشة المستخدم أبداً (docs/agent-rules.md).
#
#   IMAGE=صورة_فيها_deb_مثبَّتة [APPIMAGE=ملف] verify-offline.sh مجلد_عمل
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
E2E="$HERE/../../../tests/e2e"
W="$1"
DISPLAY="$("$E2E/xserver.sh" start)" || exit 1
export DISPLAY; unset XAUTHORITY WAYLAND_DISPLAY
case "$DISPLAY" in 127.0.0.1:*) ;; *) echo "REFUSED: $DISPLAY"; exit 3 ;; esac
X11="$("$E2E/xserver.sh" socket-dir)"
[ -S "$X11/X99" ] || { echo "مقبس الخادم غير موجود في $X11 (أعد تشغيل xserver.sh)"; exit 1; }
PROGRAMS="${PROGRAMS:-$("$HERE/../../../scripts/bundle-path.sh")/../programs}"
rm -rf "$W"; mkdir -p "$W/home" "$W/proj" "$W/shots"
cp "$PROGRAMS/features/enum.me" "$W/proj/"
mkdir -p "$W/home/.config/meem-editor" && printf '{\n  "project_dir": "/proj"\n}\n' > "$W/home/.config/meem-editor/settings.json"
OUT="$W/result.txt"; : > "$OUT"
say() { echo "$*" | tee -a "$OUT"; }
xi() { /usr/bin/python3 "$E2E/xinput.py" "$@" >/dev/null 2>&1; }
xw() { /usr/bin/python3 "$E2E/xwin.py" "$@" 2>/dev/null; }
shot() {
  id=$(xw id) || return
  import -window "$id" "$W/shots/$1.png" 2>/dev/null
}

EXTRA=(); START=/usr/bin/meem-editor; MEEM=/usr/lib/meem-editor/meem/meem
if [ -n "${APPIMAGE:-}" ]; then
  EXTRA=(--device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined -v "$APPIMAGE":/opt/editor.AppImage:ro)
  START=/opt/editor.AppImage
fi
# بلا شبكة: لا واجهة غير lo
say "network: $(podman run --rm --network=none "${IMAGE:?}" sh -c 'ls /sys/class/net | tr "\n" " "; (getent hosts meemlang.org || echo "لا DNS")' 2>&1 | tr '\n' ' ')"
t0=$(date +%s.%N)
podman run -d --rm --name mce-offline-run --network=none --read-only --userns=keep-id "${EXTRA[@]}" \
  -e DISPLAY=:99 -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 \
  -v "$X11":/tmp/.X11-unix -v "$W/home":/home/tester -v "$W/proj":/proj -w /proj "$IMAGE" "$START" >/dev/null
for _ in $(seq 1 400); do xw id >/dev/null && break; sleep 0.05; done
xw id >/dev/null || { say "NOWINDOW (بلا شبكة)"; podman logs mce-offline-run 2>&1 | tail -5; podman rm -f mce-offline-run >/dev/null 2>&1; exit 1; }
say "window-offline: $(echo "$(date +%s.%N) - $t0" | bc | xargs printf '%.2f') s"
sleep 3; xw resize 1340 730 >/dev/null; sleep 2; xw resize 1340 730 >/dev/null; sleep 5
shot o1-start-offline
say "container-network: $(podman inspect -f '{{.HostConfig.NetworkMode}}' mce-offline-run)"
# تشغيل enum.me بزر التشغيل (أول ملف في الشجرة)، ثم مقارنة ما في الطرفية بالمرجع بمجمّع الحزمة نفسه
xi click 1240 93; sleep 2; xi click 802 22; sleep 9; shot o2-run-offline
podman exec -w /proj mce-offline-run sh -c 'for m in /usr/lib/meem-editor/meem/meem /tmp/.mount_*/usr/lib/meem-editor/meem/meem; do [ -x "$m" ] && exec "$m" enum.me; done' > "$W/run.out" 2>&1
say "run-offline: $(diff -q "$W/run.out" <(grep -v '^--- exit' "$PROGRAMS/features/enum.out") >/dev/null && echo 'يطابق enum.out' || echo 'يختلف')"
# بناء مستقل بزر «بناء» ثم Enter (الاسم الافتراضي: enum)، وتشغيل الناتج في الحاوية نفسها
xi click 578 22; sleep 2; xi key Return
for _ in $(seq 1 120); do [ -x "$W/proj/enum" ] && break; sleep 1; done
sleep 2; shot o3-built-offline
if [ -x "$W/proj/enum" ]; then
  podman exec -w /proj mce-offline-run ./enum > "$W/built.out" 2>&1
  say "built-offline: rc=$? $(diff -q "$W/built.out" <(grep -v '^--- exit' "$PROGRAMS/features/enum.out") >/dev/null && echo 'يطابق enum.out' || echo 'يختلف')"
else
  say "built-offline: لم يُبنَ الملف"
fi
xw close >/dev/null; sleep 4
podman rm -f mce-offline-run >/dev/null 2>&1
say "done"
