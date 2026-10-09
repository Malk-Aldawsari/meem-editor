#!/bin/bash
# يشغّل سيناريو الاختبار داخل التطبيق (src/e2e/scenario.ts) على مشروع مؤقت منسوخ، ويطبع الخلاصة.
#
#   tests/e2e/run.sh [مجلد_عمل]        (الافتراضي: مجلد مؤقت جديد)
#
# - المجمّع يُنسخ (للقراءة) من MIM_COMPILER_ROOT/my_compiler، والافتراضي المجلد الأب للمحرر.
# - المفسّر: MIM_PYTHON، والافتراضي ‎.env/bin/python‎ بجانب المجمّع. يُكتب في إعدادات مؤقتة
#   (MCE_CONFIG_DIR) فلا تُمسّ إعدادات المستخدم ولا يُنشأ رابط رمزي.
# - تُفتح نافذة المحرر على الشاشة الحالية بضع دقائق؛ يلزم python-xlib لـ /usr/bin/python3 و ImageMagick (import).
HERE="$(cd "$(dirname "$0")" && pwd)"
EDITOR_ROOT="$(cd "$HERE/../.." && pwd)"
ROOT="${MIM_COMPILER_ROOT:-$(cd "$EDITOR_ROOT/.." && pwd)}"
PY="${MIM_PYTHON:-$ROOT/.env/bin/python}"
MODE=full; if [ "$1" = "--no-meem" ]; then MODE=nomeem; shift; elif [ "$1" = "--rtl" ]; then MODE=rtl; shift; elif [ "$1" = "--explorer" ]; then MODE=explorer; shift; fi
W="${1:-$(mktemp -d)}"
# مجلد العمل يُفرَّغ قبل كل تشغيل: لا نقبل إلا مجلداً أنشأه هذا السكربت (فيه العلامة) أو مجلداً بلا proj
if [ -e "$W/proj" ] && [ ! -e "$W/.mce-e2e" ]; then
  echo "المجلد $W فيه proj ليس من صنع هذا السكربت؛ اختر مجلد عمل آخر." >&2; exit 1
fi
mkdir -p "$W/proj" "$W/cfg" "$W/shots" && touch "$W/.mce-e2e"

# المشروع المؤقت لا يحوي المجمّع: المحرر يعمل بالأمر meem وحده. البرامج المرجعية تُنسخ من مصدر المجمّع (للقراءة).
PROGRAMS="${MIM_PROGRAMS:-$ROOT/my_compiler/tests/programs}"
cd "$W/proj" || exit 1
find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +
cp "$HERE"/fixtures/* . && cp "$PROGRAMS/كل_اللغة.م" "$PROGRAMS/كل_اللغة.in" .
# ملفات القبول للوحدات، في مجلد فرعي من المشروع (نسخة؛ الأصل في المجمّع لا يُمسّ)
rm -rf متعدد && cp -r "$PROGRAMS/متعدد" متعدد && rm -f متعدد/*.out متعدد/*.args
printf 'اطبع("مرحبا بالعالم")\n' > عربي.م
printf 'اطبع("العدد 42 من items يساوي 3.14 تقريبا")\nاطبع("ملف main.م سطر 12: خطأ في الدالة print")\n' > مختلط.م
printf 'اسم = اقرأ("ما اسمك؟ ")\nاطبع("اهلا يا ", اسم, " — تم")\n' > قراءة.م
printf 'اطبع(غير_معرف)\n' > خطأ_كود.م
printf '# ملف ا\nاطبع("ا")\n' > ا.م
printf '# ملف ب\nاطبع("ب")\n' > ب.م
printf 'اطبع("نسخة 1")\n' > خارجي.م
rm -rf "$W"/cfg/* "$W"/shots/*.png "$W/e2e.log"
printf '{}' > "$W/cfg/settings.json"

# الأمر meem: يُثبَّت من مصدر المجمّع في مجلد العمل (نسخ ملفات؛ لا يُمسّ المصدر) ويوضع في PATH للتطبيق وطرفيته
(cd "$ROOT/my_compiler" && PYTHONDONTWRITEBYTECODE=1 "$PY" install.py --prefix "$W/meem" --bin "$W/meem/bin" > "$W/install.log" 2>&1) || { cat "$W/install.log"; exit 1; }
if [ "$MODE" != nomeem ]; then export PATH="$W/meem/bin:$PATH"; fi
# مجمّع زائف بعقد أحدث مما يدعمه المحرر (لحالة عدم التوافق)
mkdir -p "$W/fake" && printf '#!/bin/sh\necho \047{"name": "meem", "version": "9.9.9", "contract": 99, "language_info": 9, "check_json": 9, "python": "3", "llvmlite": "1"}\047\n' > "$W/fake/meem" && chmod +x "$W/fake/meem"
printf 'قبل-الاختبار' | xclip -i -selection clipboard 2>/dev/null

cd "$EDITOR_ROOT" || exit 1
("$HERE/orchestrate.sh" "$W" > /dev/null 2>&1 &)
MCE_TRASH_DIR="$W/trash" MCE_CONFIG_DIR="$W/cfg" MCE_E2E_LOG="$W/e2e.log" VITE_E2E=1 VITE_E2E_PROJECT="$W/proj" VITE_E2E_MODE="$MODE" VITE_E2E_FAKE_MEEM="$W/fake/meem" \
  timeout 1300 npm run tauri dev > "$W/tauri.log" 2>&1
echo "tauri dev exit=$?  (مجلد العمل: $W)"
sleep 5
echo "PASS=$(grep -ac '^PASS' "$W/e2e.log")"
grep -a "^FAIL\|^DONE" "$W/e2e.log" | cut -c1-700
grep -a "عمليات\|المحرر\|FINISHED\|TIMEOUT\|CLIPBOARD\|PROCS\|NOFOCUS\|NOWINDOW" "$W/outside.log"
grep -a "^NOTE" "$W/e2e.log" | cut -c1-300
# ملفات القبول: ما رآه المحرر (أسطر MULTI في السجل) يُقارن بما يعطيه المجمّع مباشرة على الملفات الأصلية
[ "$MODE" = full ] && PYTHONUTF8=1 /usr/bin/python3 - "$W/e2e.log" "$PROGRAMS/متعدد" "$W/meem/bin/meem" <<'PYEOF'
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
