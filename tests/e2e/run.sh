#!/bin/bash
# يشغّل سيناريو الاختبار داخل التطبيق (src/e2e/scenario.ts) على مشروع مؤقت منسوخ، ويطبع الخلاصة.
#
#   tests/e2e/run.sh [مجلد_عمل]        (الافتراضي: مجلد مؤقت جديد)
#
# - المجمّع: حزمته المثبَّتة بإصدار معروف (MEEM_BUNDLE، وإلا ما يسمّيه src-tauri/meem-bundle.json في ‎../.bundles‎)،
#   لا شجرة المجمّع الحية. البرامج المرجعية من اللقطة المحفوظة بجوار الحزمة (أو MIM_PROGRAMS).
# - الإعدادات مؤقتة (MCE_CONFIG_DIR) فلا تُمسّ إعدادات المستخدم.
# - مجلد العمل يُفضَّل أن يكون على القرص لا في ‎/tmp‎ إن كان ‎/tmp‎ في الذاكرة.
# - نافذة المحرر وكل نقرة ومفتاح ولقطة على خادم عرض افتراضي معزول في حاوية (tests/e2e/xserver.sh)، لا على
#   شاشة المستخدم أبداً (docs/agent-rules.md). يلزم podman، و python-xlib لـ /usr/bin/python3، و ImageMagick و xclip.
HERE="$(cd "$(dirname "$0")" && pwd)"
EDITOR_ROOT="$(cd "$HERE/../.." && pwd)"
# تشغيل واحد في المرة: نسخة محرر باقية من تشغيل سابق أو خادم تطوير على المنفذ 1420 تجعل النافذة الجديدة فارغة
if pgrep -x meem-editor >/dev/null || ss -ltn 2>/dev/null | grep -q ":1420 "; then
  echo "نسخة من المحرر أو خادم التطوير (المنفذ 1420) ما زالت تعمل من تشغيل سابق؛ أوقفها أولاً." >&2; exit 1
fi
BUNDLE="$("$EDITOR_ROOT/scripts/bundle-path.sh")" || exit 1
# العرض: الخادم الافتراضي وحده. لا يُورَّث شيء من جلسة المستخدم (شاشته، تفويضها، Wayland).
DISPLAY="$("$HERE/xserver.sh" start)" || exit 1
export DISPLAY
unset XAUTHORITY WAYLAND_DISPLAY
export GDK_BACKEND=x11
# الخادم الافتراضي بلا تسريع رسوميات: تصيير برمجي، وإلا بقيت نافذة WebKit فارغة
export LIBGL_ALWAYS_SOFTWARE=1
MODE=full; if [ "$1" = "--no-meem" ]; then MODE=nomeem; shift; elif [ "$1" = "--rtl" ]; then MODE=rtl; shift; elif [ "$1" = "--explorer" ]; then MODE=explorer; shift; elif [ "$1" = "--bundle" ]; then MODE=bundle; shift; elif [ "$1" = "--problems" ]; then MODE=problems; shift; elif [ "$1" = "--terminal" ]; then MODE=terminal; shift; elif [ "$1" = "--build" ]; then MODE=build; shift; elif [ "$1" = "--bidi" ]; then MODE=bidi; shift; elif [ "$1" = "--stdlib" ]; then MODE=stdlib; shift; elif [ "$1" = "--crash" ]; then MODE=crash; shift; fi
W="${1:-$(mktemp -d)}"
# مجلد العمل يُفرَّغ قبل كل تشغيل: لا نقبل إلا مجلداً أنشأه هذا السكربت (فيه العلامة) أو مجلداً بلا proj
if [ -e "$W/proj" ] && [ ! -e "$W/.mce-e2e" ]; then
  echo "المجلد $W فيه proj ليس من صنع هذا السكربت؛ اختر مجلد عمل آخر." >&2; exit 1
fi
mkdir -p "$W/proj" "$W/cfg" "$W/shots" && touch "$W/.mce-e2e"

# المشروع المؤقت لا يحوي المجمّع: المحرر يعمل بالأمر meem وحده. البرامج المرجعية تُنسخ من مصدر المجمّع (للقراءة).
PROGRAMS="${MIM_PROGRAMS:-$BUNDLE/../programs}"
# حزمة غير مثبَّتة (MEEM_BUNDLE يشير إلى ناتج بناء المجمّع مباشرة) بلا لقطة برامج بجوارها: برامج النسخة المثبَّتة
if [ ! -d "$PROGRAMS" ]; then PROGRAMS="$(env -u MEEM_BUNDLE "$EDITOR_ROOT/scripts/bundle-path.sh")/../programs"; fi
cd "$W/proj" || exit 1
find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp "$HERE"/fixtures/* . && cp "$PROGRAMS/كل_اللغة.م" "$PROGRAMS/كل_اللغة.in" .
# البرامج بصيغة ميم 0.17؛ ومع مجمّع أقدم لا يعلن collections-library (0.10 المثبَّت الآن) نسخها القديمة
# (tests/e2e/fixtures-0.10، تُحذف عند تثبيت 0.17.x). واسم نوع العدد الصحيح من وصف المجمّع (عدد، أو عدد64 منذ 0.12)
LANG_INFO="$("$BUNDLE/meem" --list-keywords --json)"
if ! printf '%s' "$LANG_INFO" | /usr/bin/python3 -c 'import json,sys; sys.exit(0 if "collections-library" in json.load(sys.stdin)["features"] else 1)'; then
  cp "$HERE"/fixtures-0.10/*.م .
fi
# (كما يفعل commonTypes في src/language/info.ts)
INT="$(printf '%s' "$LANG_INFO" | /usr/bin/python3 -c 'import json,sys
types = [(t["word"], t.get("description", "")) for t in json.load(sys.stdin)["types"]]
names = [w for w, _ in types]
print("عدد" if "عدد" in names else next((w for w, desc in types if "العدد الصحيح الحرفي" in desc), "عدد"))')"
# ملفات القبول للوحدات، في مجلد فرعي من المشروع (نسخة؛ الأصل في المجمّع لا يُمسّ)
rm -rf متعدد && cp -r "$PROGRAMS/متعدد" متعدد && rm -f متعدد/*.out متعدد/*.args
printf 'اطبع("مرحبا بالعالم")\n' > عربي.م
printf 'اطبع("العدد 42 من items يساوي 3.14 تقريبا")\nاطبع("ملف main.م سطر 12: خطأ في الدالة print")\n' > مختلط.م
printf 'اسم = اقرأ("ما اسمك؟ ")\nاطبع("اهلا يا ", اسم, " — تم")\n' > قراءة.م
printf 'اطبع(غير_معرف)\n' > خطأ_كود.م
printf '# ملف ا\nاطبع("ا")\n' > ا.م
printf '# ملف ب\nاطبع("ب")\n' > ب.م
printf 'اطبع("نسخة 1")\n' > خارجي.م
# وحدة ليست بترميز UTF-8 وملف يستوردها (المجمّع يبلّغ عند سطر الاستيراد)
# أمثلة 0.7.0 المرجعية (أخطاء جرّب/والا، تعداد، مخصصات) وخرجها المتوقع، إن وُجدت في لقطة البرامج
if [ -f "$PROGRAMS/ميزات/تعداد.م" ]; then
  mkdir -p ميزات070 && for f in اخطاء_جرب_والا تعداد مخصصات; do cp "$PROGRAMS/ميزات/$f.م" "$PROGRAMS/ميزات/$f.out" ميزات070/; done
fi
# عودية بلا حالة توقف: تجاوز المكدس (رمز 3، رسالة بلا موضع منذ 0.6.0)
printf 'داله ع(ن %s) %s:\n    ارجع ع(ن + 1)\nاطبع(ع(1))\n' "$INT" "$INT" > مكدس.م
mkdir -p ترميز && printf '\377\376 ليس نصا' > ترميز/مكسور.م && printf 'استورد مكسور\nاطبع(1)\n' > ترميز/يستورد.م
rm -rf "$W"/cfg/* "$W"/shots/*.png "$W/e2e.log"
printf '{}' > "$W/cfg/settings.json"

# نسخة التطوير تجد الحزمة وحدها: MEEM_BUNDLE إن حُدّد، وإلا النسخة المثبَّتة في ‎../.bundles‎ (أو MEEM_BUNDLES).
# وضع --bundle يتركها تجدها بلا متغير (كما يشغّل المطوّر npm run tauri dev)، ووضع --no-meem يوجّهها إلى مجلد
# نسخ فارغ فتُعرض رسالة «ثبّت الحزمة» بأمرها.
case "$MODE" in
  nomeem) unset MEEM_BUNDLE; mkdir -p "$W/empty-bundles"; export MEEM_BUNDLES="$W/empty-bundles" ;;
  bundle) if [ -z "${MEEM_BUNDLE:-}" ]; then unset MEEM_BUNDLE; fi ;;
  *) export MEEM_BUNDLE="$BUNDLE" ;;
esac
# سجل تصحيح إدخال الطرفية (ملف مخفي في المشروع ليقرأه الاختبار) في وضع --bundle
if [ "$MODE" = bundle ]; then export MEEM_DEBUG_INPUT="$W/proj/.input-debug.log"; fi
# مجمّعات مخصصة للاختبار: غلاف حول المضمَّن فحصه الذاتي بطيء، وآخر فحصه الذاتي يفشل
mkdir -p "$W/slow" "$W/broken"
printf '#!/bin/sh\n[ "$1" = --self-test ] && sleep 4\nexec "%s/meem" "$@"\n' "$BUNDLE" > "$W/slow/meem"
printf '#!/bin/sh\ncase "$1" in --version) exec "%s/meem" "$@";; --self-test) echo "meem: الفحص الذاتي فشل: تعذّر تحميل LLVM" >&2; exit 1;; esac\nexit 1\n' "$BUNDLE" > "$W/broken/meem"
# مجمّع مخصص يعلن دعم البناء (features) فوق الحزمة نفسها: لاختبار أمر «بناء» قبل أن يعلنه المجمّع
mkdir -p "$W/withbuild"
printf '#!/bin/sh\ncase " $* " in *" --list-keywords "*) "%s/meem" "$@" | sed \047s/"features": \\[/"features": ["build", /\047 ;; *) exec "%s/meem" "$@" ;; esac\n' "$BUNDLE" "$BUNDLE" > "$W/withbuild/meem"
# مجمّع مخصص يسجّل وسائط كل استدعاء في ملف مخفي بالمشروع (ليتحقق الاختبار من الأمر المنفَّذ فعلاً) ثم ينفّذ المضمَّن،
# وآخر كمجمّع أقدم: لا يعلن build-opt ولا build-o0 ولا cpu-native ولا list-options ويرفض --list-options (فيُستعمل محلل نص --help)
mkdir -p "$W/logged" "$W/old"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/proj/.meem-calls.log"\nexec "%s/meem" "$@"\n' "$W" "$BUNDLE" > "$W/logged/meem"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s/proj/.meem-calls.log"\ncase " $* " in\n  *" --list-options "*) echo "خطأ: خيار غير معروف: --list-options" >&2; exit 1 ;;\n  *" --list-keywords "*) "%s/meem" "$@" | sed -e \047s/"build-opt"/"x-build-opt"/\047 -e \047s/"list-options"/"x-list-options"/\047 -e \047s/"build-o0"/"x-build-o0"/\047 -e \047s/"cpu-native"/"x-cpu-native"/\047 ;;\n  *) exec "%s/meem" "$@" ;;\nesac\n' "$W" "$BUNDLE" "$BUNDLE" > "$W/old/meem"
chmod +x "$W/slow/meem" "$W/broken/meem" "$W/withbuild/meem" "$W/logged/meem" "$W/old/meem"
# مجمّع زائف بعقد أحدث مما يدعمه المحرر (لحالة عدم التوافق)
mkdir -p "$W/fake" && printf '#!/bin/sh\necho \047{"name": "meem", "version": "9.9.9", "contract": 99, "language_info": 9, "check_json": 9, "python": "3", "llvmlite": "1"}\047\n' > "$W/fake/meem" && chmod +x "$W/fake/meem"
printf 'قبل-الاختبار' | xclip -i -selection clipboard 2>/dev/null

cd "$EDITOR_ROOT" || exit 1
# بيانات المحرر المحلية (السجل ونسخ الاستعادة وبيانات الواجهة) في مجلد العمل لا في ‎~/.local/share/meem-editor‎،
# وما يُفتح خارج المحرر (رابط أو مجلد) يُكتب في ملف بدل أن يُفتح متصفح أو مدير ملفات
# وذاكرة WebKit (WebKitCache) لا تتبع MCE_DATA_DIR: كانت تُكتب في ‎~/.local/share/meem-editor‎ الحقيقي، فمجلدا XDG هنا أيضاً
rm -rf "$W/data" "$W/xdg"; mkdir -p "$W/data" "$W/xdg/data" "$W/xdg/cache"
launch() {   # launch وضع مهلة
  "$HERE/orchestrate.sh" "$W" > /dev/null 2>&1 &
  local orchestrator=$!
  VITE_E2E_ZSH="${MCE_E2E_ZSH:-}" MCE_TRASH_DIR="$W/trash" MCE_CONFIG_DIR="$W/cfg" MCE_E2E_LOG="$W/e2e.log" VITE_E2E=1 VITE_E2E_PROJECT="$W/proj" VITE_E2E_MODE="$1" VITE_E2E_FAKE_MEEM="$W/fake/meem" VITE_E2E_BUNDLE="$BUNDLE" VITE_E2E_SLOW_MEEM="$W/slow/meem" VITE_E2E_BROKEN_MEEM="$W/broken/meem" VITE_E2E_BUILD_MEEM="$W/withbuild/meem" VITE_E2E_LOGGED_MEEM="$W/logged/meem" VITE_E2E_OLD_MEEM="$W/old/meem" \
    MCE_DATA_DIR="$W/data" MCE_OPEN_LOG="$W/proj/.open-log" VITE_E2E_DATA="$W/data" \
    XDG_DATA_HOME="$W/xdg/data" XDG_CACHE_HOME="$W/xdg/cache" \
    MCE_INSTANCE_SOCKET="$W/instance.sock" \
    timeout "$2" npm run tauri dev > "$W/tauri-$1.log" 2>&1
  echo "tauri dev ($1) exit=$?  (مجلد العمل: $W)"
  # المرحلة التي تنتهي بعطل مقصود لا تبلغ DONE: يُوقف منسّقها هنا
  kill "$orchestrator" 2>/dev/null
}
if [ "$MODE" = crash ]; then
  # المرحلة 1: عمل غير محفوظ ثم عطل مقصود ينهي العملية؛ المرحلة 2: البدء التالي يكتشفه (الإعدادات والبيانات نفسها)
  # ملفات الاستعادة (src/e2e/crash.ts): مسار عربي متداخل، وملف كبير (نحو 5 م.ب)، وملف يُحذف بين المرحلتين
  mkdir -p "$W/proj/مجلد عربي/فرعي" && printf 'اطبع("قبل")\n' > "$W/proj/مجلد عربي/فرعي/ملف تجربة.م"
  yes 'س = 1 # سطر من ملف كبير لاختبار الاستعادة' | head -n 70000 > "$W/proj/كبير.م"
  printf 'اطبع("سيُحذف")\n' > "$W/proj/سيُحذف.م"
  export MEEM_ALLOW_TEST_CRASH=1
  launch crash1 400
  rm -f "$W/proj/سيُحذف.م"
  launch crash2 400
  unset MEEM_ALLOW_TEST_CRASH
  # الإغلاق السليم في آخر المرحلة 2 يفرّغ مجلد الاستعادة (وفيه نسخة تركها الاختبار عمداً)
  if [ -d "$W/data/recovery" ] && [ -z "$(ls -A "$W/data/recovery")" ] && grep -q "إغلاق سليم" "$W/data/logs/meem-editor.log"; then
    echo "PASS استعادة 6: الإغلاق السليم فرّغ مجلد الاستعادة" >> "$W/e2e.log"
  else
    echo "FAIL استعادة 6: مجلد الاستعادة بعد الإغلاق السليم: $(ls -A "$W/data/recovery" 2>&1 | tr '\n' ' ')" >> "$W/e2e.log"
  fi
else
  launch "$MODE" 1300
fi
cp "$W/tauri-$MODE.log" "$W/tauri.log" 2>/dev/null || cp "$W/tauri-crash2.log" "$W/tauri.log" 2>/dev/null
sleep 5
echo "PASS=$(grep -ac '^PASS' "$W/e2e.log")"
if grep -q "^BLANK-WINDOW" "$W/outside.log" 2>/dev/null; then
  echo "نافذة المحرر ظهرت فارغة على خادم العرض الافتراضي: توقف التشغيل. اسأل صاحب المشروع ولا تجرّب بالنقر (docs/agent-rules.md)."
fi
grep -a "^FAIL\|^DONE" "$W/e2e.log" | cut -c1-700
grep -a "عمليات\|المحرر\|FINISHED\|TIMEOUT\|CLIPBOARD\|PROCS\|NOFOCUS\|NOWINDOW" "$W/outside.log"
grep -a "^NOTE" "$W/e2e.log" | cut -c1-300
# ملفات القبول: ما رآه المحرر (أسطر MULTI في السجل) يُقارن بما يعطيه المجمّع مباشرة على الملفات الأصلية
[ "$MODE" = full ] && PYTHONUTF8=1 /usr/bin/python3 - "$W/e2e.log" "$PROGRAMS/متعدد" "$BUNDLE/meem" <<'PYEOF'
import json, subprocess, sys
log, folder, meem = sys.argv[1], sys.argv[2], sys.argv[3]
seen = [line.split(" ", 4) for line in open(log, encoding="utf-8", errors="replace") if line.startswith("MULTI ")]
bad = 0
for _, name, errors, warnings, *files in seen:
    out = subprocess.run([meem, "--check", "--json", name], cwd=folder, capture_output=True, text=True).stdout
    truth = json.loads(out)
    want_files = ",".join(sorted({"متعدد/" + (d.get("file") or name) for d in truth["diagnostics"] if not (d.get("file") or "").startswith("<")}))
    got = (int(errors), int(warnings), (files[0].strip() if files else ""))
    want = (truth["summary"]["errors"], truth["summary"]["warnings"], want_files)
    if got != want:
        bad += 1
        print(f"MULTI-MISMATCH {name}: المحرر {got} والمجمّع {want}")
print(f"MULTI ملفات القبول المقارنة بالمجمّع: {len(seen)}، المختلف: {bad}")
PYEOF
