#!/bin/bash
# يتحقق من حزمة إصدار في حاوية توزيعة نظيفة، على خادم العرض الافتراضي وحده (docs/agent-rules.md):
#   زمن ظهور النافذة أول مرة، و«حول» (إصدار ميم والرخص)، وتشغيل مثال الأخطاء ومثال التعداد بزر التشغيل، وبناء مستقل
#   يُشغَّل في الحاوية نفسها، والكتابة بتخطيط عربي (setxkbmap ara) في المحرر (يُحفظ ويُقارن الملف) وفي الطرفية.
#
#   IMAGE=localhost/mce-test-jammy [APPIMAGE=ملف] verify-release.sh مجلد_عمل
#
# النقر بإحداثيات نافذة 1340×730 (تُضبط أولاً). كل لقطة لنافذة المحرر وحدها، ولا تُحفظ إن كانت فارغة؛ ونافذة فارغة
# عند البدء توقف التحقق كله (لا تجريب بالنقر).
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
E2E="$HERE/../../../tests/e2e"
W="$1"
DISPLAY="$("$E2E/xserver.sh" start)" || exit 1
export DISPLAY; unset XAUTHORITY WAYLAND_DISPLAY
case "$DISPLAY" in 127.0.0.1:*) ;; *) echo "REFUSED: $DISPLAY"; exit 3 ;; esac
PROGRAMS="${PROGRAMS:-$("$HERE/../../../scripts/bundle-path.sh")/../programs}"
rm -rf "$W"; mkdir -p "$W/home" "$W/proj" "$W/shots"
cp "$PROGRAMS/features/errors_try_iferr.me" "$PROGRAMS/features/enum.me" "$W/proj/"
: > "$W/proj/typing.me"
# مثال فيه خطأ ترجمة (آخر الشجرة ترتيباً): قائمة المشاكل تعرض معرّف الرسالة (منذ ميم 0.8.0)
printf 'print(not_defined)\n' > "$W/proj/x_error.me"
OUT="$W/result.txt"; : > "$OUT"
say() { echo "$*" | tee -a "$OUT"; }
xi() { /usr/bin/python3 "$E2E/xinput.py" "$@" >/dev/null 2>&1; }
xw() { /usr/bin/python3 "$E2E/xwin.py" "$@" 2>/dev/null; }
shot() {
  id=$(xw id) || return
  # المؤشر خارج النافذة وتلميح GTK مغلق قبل اللقطة (وإلا قرأت «import -window» ما يغطيه التلميح أسود)
  xw unhover >/dev/null
  import -window "$id" "$W/shots/.cap.png" 2>/dev/null || return
  if [ "$(convert "$W/shots/.cap.png" -format '%[fx:standard_deviation<0.002?1:0]' info:)" = 1 ]; then
    rm -f "$W/shots/.cap.png"; say "BLANK $1"; return 1
  fi
  mv "$W/shots/.cap.png" "$W/shots/$1.png"
}

setxkbmap -display "$DISPLAY" us
# أول حاوية من صورة جديدة بـ --userns=keep-id يهيّئ لها podman طبقات الصورة مرة واحدة (4–10 ث بحسب حجمها؛ قيس في
# 2026-10-26: 4.75 ث ثم 0.65 ث). هذا من بيئة الاختبار لا من المحرر، فيُقاس وحده قبل زمن ظهور النافذة.
t0=$(date +%s.%N)
podman run --rm --read-only --userns=keep-id --network=host "${IMAGE:?}" true >/dev/null 2>&1
say "container-first-use: $(echo "$(date +%s.%N) - $t0" | bc | xargs printf '%.2f') s (podman، لا المحرر)"
# أول تشغيل بمجلد منزل فارغ تماماً: ما الذي ينشئه المحرر بنفسه (الإعدادات والبيانات)؟
t0=$(date +%s.%N)
(CLEAN="$W" "$HERE/run-distro.sh" > "$W/app-fresh.log" 2>&1 &)
for _ in $(seq 1 240); do xw id >/dev/null && break; sleep 0.05; done
xw id >/dev/null || { say "NOWINDOW (أول تشغيل)"; exit 1; }
say "window-first-ever: $(echo "$(date +%s.%N) - $t0" | bc | xargs printf '%.2f') s"
sleep 1; xw resize 1340 730 >/dev/null; sleep 6
shot v0-fresh-start || { say "نافذة فارغة عند البدء: توقف. اسأل صاحب المشروع."; xw close >/dev/null; exit 4; }
# الإعدادات ⚙ ثم «حفظ»، كما يحفظها المستخدم أول مرة: هنا ينشئ المحرر مجلد إعداداته
xi click 1240 22; sleep 2; shot v0-fresh-settings; xi click 433 676; sleep 2
xw close >/dev/null; sleep 4; podman rm -f mce-distro-run >/dev/null 2>&1
say "fresh-folders: $(cd "$W/home" && find .config .local/share .cache -maxdepth 1 -mindepth 1 2>/dev/null | sort | tr '\n' ' ')"
say "fresh-settings: $([ -f "$W/home/.config/meem-editor/settings.json" ] && echo "أنشأ المحرر .config/meem-editor/settings.json" || echo 'لم يُنشأ')"
# ثم المشروع مفتوح عند البدء (كما يتركه المستخدم بعد أول «فتح مجلد»)
mkdir -p "$W/home/.config/meem-editor" && printf '{\n  "project_dir": "/proj"\n}\n' > "$W/home/.config/meem-editor/settings.json"
seeded=$(md5sum < "$W/home/.config/meem-editor/settings.json")
t0=$(date +%s.%N)
(CLEAN="$W" "$HERE/run-distro.sh" > "$W/app.log" 2>&1 &)
for _ in $(seq 1 240); do xw id >/dev/null && break; sleep 0.05; done
xw id >/dev/null || { say "NOWINDOW"; exit 1; }
say "window-second: $(echo "$(date +%s.%N) - $t0" | bc | xargs printf '%.2f') s"
sleep 1; xw resize 1340 730 >/dev/null; sleep 7
shot v1-start || { say "نافذة فارغة عند البدء: توقف. اسأل صاحب المشروع."; xw close >/dev/null; exit 4; }

# «حول»
xi click 1318 22; sleep 3; shot v2-about; xi key Escape; sleep 1
say "desktop-entry: $(podman exec mce-distro-run sh -c 'cat /usr/share/applications/meem-editor.desktop 2>/dev/null || cat /tmp/.mount_*/meem-editor.desktop 2>/dev/null' | grep -E '^(Name|Exec|Icon|StartupWMClass)=' | tr '\n' ' ')"
say "window-title: $(/usr/bin/python3 -c 'from Xlib import display; import sys
d=display.Display()
def walk(w):
    try:
        c=w.get_wm_class() or ()
        if "meem-editor" in c and w.get_wm_protocols():
            p=w.get_full_property(d.intern_atom("_NET_WM_NAME"), d.intern_atom("UTF8_STRING"))
            print(p.value.decode() if p else w.get_wm_name(), c); sys.exit(0)
        for ch in w.query_tree().children: walk(ch)
    except SystemExit: raise
    except Exception: pass
walk(d.screen().root)' 2>&1)"
# الأيقونات (0.3.0): أيقونة النافذة كما يراها مدير النوافذ وشريط المهام (_NET_WM_ICON)، ونوع ملفات .me وأيقونته
say "wm-icon: $(/usr/bin/python3 "$E2E/xicon.py" "$W/shots/v1b-window-icon.png" 2>&1 | tr '\n' ' ')"
if [ -z "${APPIMAGE:-}" ]; then
  say "deb-icons: $(podman exec mce-distro-run sh -c 'dpkg -L meem-editor | grep -cE "/icons/hicolor/.*/apps/"; dpkg -L meem-editor | grep -cE "/mimetypes/text-x-meem"; dpkg -L meem-editor | grep -c "/mime/packages/meem-editor.xml"' | tr '\n' ' ')(تطبيق، نوع .me، تعريف MIME)"
  say "mime-db: $(podman exec mce-distro-run sh -c 'grep -h "x-meem:\*\.me" /usr/share/mime/globs2; [ -f /usr/share/mime/text/x-meem.xml ] && echo "text/x-meem.xml موجود"; grep -c text-x-meem /usr/share/icons/hicolor/icon-theme.cache 2>/dev/null || echo "لا icon-theme.cache"' 2>&1 | tr '\n' ' ')"
  podman cp mce-distro-run:/usr/share/icons/hicolor/48x48/mimetypes/text-x-meem.png "$W/shots/v1c-mime-icon-48.png" 2>/dev/null
  podman cp mce-distro-run:/usr/share/icons/hicolor/128x128/apps/meem-editor.png "$W/shots/v1d-app-icon-128.png" 2>/dev/null
else
  say "appimage-icon: $(podman exec mce-distro-run sh -c 'for f in /tmp/.mount_*/meem-editor.png /tmp/.mount_*/.DirIcon; do [ -e "$f" ] && md5sum -b "$f" | cut -c1-12; done' 2>&1 | tr '\n' ' ')(md5 لـ meem-editor.png و.DirIcon)"
fi
# 0.4.0: مثيل واحد وفتح ملف ممرَّر: تشغيل ثانٍ بملف .me والمحرر يعمل يرسله إليه ويخرج، والملف يُفتح في النافذة نفسها
START=/usr/bin/meem-editor; [ -n "${APPIMAGE:-}" ] && START=/opt/editor.AppImage
count_windows() { DISPLAY=$DISPLAY /usr/bin/python3 -c '
from Xlib import display
d=display.Display(); n=0
def walk(w):
    global n
    try:
        if "meem-editor" in (w.get_wm_class() or ()) and w.get_wm_protocols(): n+=1
        for c in w.query_tree().children: walk(c)
    except Exception: pass
walk(d.screen().root); print(n)' 2>&1; }
before_windows=$(count_windows)
say "second-launch: $(podman exec -w /proj mce-distro-run sh -c "timeout 20 $START /proj/enum.me; echo rc=\$?" 2>&1 | tail -1)، نوافذ المحرر (WM_CLASS) قبل ${before_windows} وبعد $(count_windows)"
sleep 3; shot v1e-opened-by-second-launch
if [ -z "${APPIMAGE:-}" ]; then
  say "mime-default: $(podman exec mce-distro-run sh -c 'grep -h "text/x-meem" /usr/share/applications/mimeinfo.cache 2>/dev/null || echo "لا mimeinfo.cache (desktop-file-utils غير مثبَّت)"; grep -h "^MimeType" /usr/share/applications/meem-editor.desktop' 2>&1 | tr '\n' ' ')"
  # بلا سطح مكتب يستعمل xdg-mime الأداة file (لا تعرف shared-mime-info)، وفي GNOME يستعمل gio (يقرأ قاعدة MIME)
  say "xdg-mime: filetype=$(podman exec -w /proj mce-distro-run sh -c 'xdg-mime query filetype /proj/enum.me 2>&1')، وفي GNOME=$(podman exec -w /proj -e XDG_CURRENT_DESKTOP=GNOME mce-distro-run sh -c 'xdg-mime query filetype /proj/enum.me 2>&1')، default=$(podman exec mce-distro-run sh -c 'xdg-mime query default text/x-meem 2>&1')"
  say "license-doc: $(podman exec mce-distro-run sh -c 'ls /usr/share/doc/meem-editor/ | tr "\n" " "; sed -n 2p /usr/share/doc/meem-editor/LICENSE' 2>&1 | tr '\n' ' ')"
else
  say "license-doc: $(podman exec mce-distro-run sh -c 'ls /tmp/.mount_*/usr/share/doc/meem-editor/ | tr "\n" " "' 2>&1)"
  # نوع ملفات .me وأيقونته (شعار اللغة) داخل AppImage، لأدوات دمجه في النظام (appimaged وAppImageLauncher)
  say "appimage-mime: $(podman exec mce-distro-run sh -c 'cd /tmp/.mount_*/usr/share && grep -c "x-meem" mime/packages/meem-editor.xml; ls icons/hicolor/*/mimetypes/text-x-meem.* | wc -l' 2>&1 | tr '\n' ' ')(تعريف MIME، وأيقونات النوع)"
fi
say "meem-in-package: $(podman exec mce-distro-run sh -c 'for m in /usr/lib/meem-editor/meem/meem /tmp/.mount_*/usr/lib/meem-editor/meem/meem; do [ -x "$m" ] && exec "$m" --version; done; echo غير موجود' 2>&1 | head -1)"

# مثال الأخطاء ثم التعداد بزر التشغيل (الشجرة مرتّبة: enum، errors_try_iferr، typing، x_error)
xi click 100 117; sleep 2; xi click 539 22; sleep 9; shot v3-run-errors
xi click 100 93; sleep 2; xi click 539 22; sleep 9; shot v4-run-enum

# الخرج نفسه بمجمّع الحزمة في الحاوية نفسها (الطرفية في وضع التطوير يلحق بها --debug-mem تقرير الذاكرة فيدفع الخرج)
for ex in errors_try_iferr enum; do
  podman exec -w /proj mce-distro-run sh -c 'for m in /usr/lib/meem-editor/meem/meem /tmp/.mount_*/usr/lib/meem-editor/meem/meem; do [ -x "$m" ] && exec "$m" "$0.me"; done' "$ex" > "$W/$ex.out" 2>&1
  say "run-$ex: $(diff -q "$W/$ex.out" <(grep -v '^--- exit' "$PROGRAMS/features/$ex.out") >/dev/null && echo "يطابق $ex.out" || echo "يختلف عن $ex.out")"
done

# الكتابة بتخطيط عربي: المحرر (يُحفظ ويُقارن) ثم الطرفية
xi click 100 141; sleep 2; xi click 540 200; sleep 0.5
setxkbmap -display "$DISPLAY" ara; sleep 0.5
xi codes "sghl lvpfh"; sleep 1
setxkbmap -display "$DISPLAY" us; sleep 0.5
xi key ctrl+s; sleep 2; shot v6-arabic-editor
typed="$(cat "$W/proj/typing.me")"
say "arabic-editor: $([ "$typed" = "سلام مرحبا" ] && echo 'سلام مرحبا، بلا تكرار' || echo "مختلف: $typed")"
xi click 540 600; sleep 0.5
setxkbmap -display "$DISPLAY" ara; sleep 0.5
xi codes "sghl lvpfh"; sleep 1
setxkbmap -display "$DISPLAY" us; sleep 1
shot v7-arabic-terminal

# مثال الخطأ: الصف الرابع في الشجرة، ثم قائمة المشاكل من شريط الحالة (عدّاد ✖)، ومعرّف الرسالة بمجمّع الحزمة نفسه
xi click 100 165; sleep 4
# تلميح العلامة في الهامش (فيه [semantic error E0138]) ثم قائمة المشاكل من عدّادها في شريط الحالة
xi move 309 135; sleep 2; shot v8-error-tooltip
xi click 143 717; sleep 2; shot v8-error-id
say "error-id: $(podman exec -w /proj mce-distro-run sh -c 'for m in /usr/lib/meem-editor/meem/meem /tmp/.mount_*/usr/lib/meem-editor/meem/meem; do [ -x "$m" ] && exec "$m" --check --json "x_error.me"; done' 2>/dev/null | python3 -c 'import json,sys; d=json.load(sys.stdin)["diagnostics"][0]; print(d["id"], d["message"])' 2>/dev/null || echo 'تعذّر')"
xi click 143 717; sleep 1

# بناء مستقل لمثال التعداد (الاسم الافتراضي: enum)، ثم تشغيله في الحاوية نفسها
xi click 100 93; sleep 2
xi click 741 22; sleep 2; xi key Return; sleep 1
for _ in $(seq 1 120); do [ -x "$W/proj/enum" ] && break; sleep 1; done
sleep 2; shot v5-built
if [ -x "$W/proj/enum" ]; then
  podman exec -w /proj mce-distro-run ./enum > "$W/built.out" 2>&1
  say "built-run: rc=$? $(diff -q "$W/built.out" <(grep -v '^--- exit' "$PROGRAMS/features/enum.out") >/dev/null && echo 'يطابق enum.out' || echo 'يختلف عن enum.out')"
else
  say "built-run: لم يُبنَ الملف"
fi

# نافذة «فتح مجلد» (GTK): تعرض أيقونة كل ملف بنوعه، فملفات .me بأيقونة text-x-meem إن عرفها النظام. لقطة الشاشة كلها
# (النافذة منفصلة عن نافذة المحرر)
xi click 316 22; sleep 4
import -window root "$W/shots/v9-file-dialog.png" 2>/dev/null
xi key Escape; sleep 2

xw close >/dev/null; sleep 4
say "folders: $(cd "$W/home" && find .config .local/share .cache -maxdepth 1 -mindepth 1 2>/dev/null | sort | tr '\n' ' ')"
say "settings-file: $([ -f "$W/home/.config/meem-editor/settings.json" ] && echo ".config/meem-editor/settings.json" || echo 'غائب')، $([ "$(md5sum < "$W/home/.config/meem-editor/settings.json")" != "$seeded" ] && echo 'كتب فيه المحرر' || echo 'لم يكتب فيه المحرر')"
podman rm -f mce-distro-run >/dev/null 2>&1

# 0.4.0: بدء المحرر بملف ممرَّر (لا مثيلاً ثانياً): المشروع المحفوظ مجلد آخر والملف خارجه، فيصير مجلد الملف المشروعَ
# (يُكتب في الإعدادات) ويُفتح الملف؛ وسجل المحرر يذكر عدد الملفات الممرَّرة عند البدء
mkdir -p "$W/proj/مجلد_اخر"
printf '{\n  "project_dir": "/proj/مجلد_اخر"\n}\n' > "$W/home/.config/meem-editor/settings.json"
START=/usr/bin/meem-editor; [ -n "${APPIMAGE:-}" ] && START=/opt/editor.AppImage
(CLEAN="$W" "$HERE/run-distro.sh" "$START" /proj/x_error.me > "$W/app-arg.log" 2>&1 &)
for _ in $(seq 1 240); do xw id >/dev/null && break; sleep 0.05; done
if xw id >/dev/null; then
  sleep 3; xw resize 1340 730 >/dev/null; sleep 2; xw resize 1340 730 >/dev/null; sleep 6
  shot v10-started-with-file
  xw close >/dev/null; sleep 4
fi
podman rm -f mce-distro-run >/dev/null 2>&1
say "start-with-file: $(grep -o '"project_dir": *"[^"]*"' "$W/home/.config/meem-editor/settings.json")، السجل: $(grep -h 'files passed at start' "$W/home/.local/share/meem-editor/logs/meem-editor.log" 2>/dev/null | tail -1 | sed 's/^.*\] //')"
say "done"
