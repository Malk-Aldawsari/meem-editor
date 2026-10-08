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
W="${1:-$(mktemp -d)}"
# مجلد العمل يُفرَّغ قبل كل تشغيل: لا نقبل إلا مجلداً أنشأه هذا السكربت (فيه العلامة) أو مجلداً بلا proj
if [ -e "$W/proj" ] && [ ! -e "$W/.mce-e2e" ]; then
  echo "المجلد $W فيه proj ليس من صنع هذا السكربت؛ اختر مجلد عمل آخر." >&2; exit 1
fi
mkdir -p "$W/proj" "$W/cfg" "$W/shots" && touch "$W/.mce-e2e"

rsync -a --delete --exclude .git --exclude __pycache__ "$ROOT/my_compiler" "$W/proj/" || exit 1
cd "$W/proj" || exit 1
find . -maxdepth 1 -type f -delete
cp "$HERE"/fixtures/* . && cp my_compiler/tests/programs/كل_اللغة.م my_compiler/tests/programs/كل_اللغة.in .
printf 'اطبع(غير_معرف)\n' > خطأ_كود.م
printf '# ملف ا\nاطبع("ا")\n' > ا.م
printf '# ملف ب\nاطبع("ب")\n' > ب.م
printf 'اطبع("نسخة 1")\n' > خارجي.م
rm -rf "$W"/cfg/* "$W"/shots/*.png "$W/e2e.log"
printf '{"interpreter":"%s","timeout_secs":0}' "$PY" > "$W/cfg/settings.json"

cd "$EDITOR_ROOT" || exit 1
("$HERE/orchestrate.sh" "$W" > /dev/null 2>&1 &)
MCE_CONFIG_DIR="$W/cfg" MCE_E2E_LOG="$W/e2e.log" VITE_E2E=1 VITE_E2E_PROJECT="$W/proj" \
  timeout 580 npm run tauri dev > "$W/tauri.log" 2>&1
echo "tauri dev exit=$?  (مجلد العمل: $W)"
sleep 5
echo "PASS=$(grep -ac '^PASS' "$W/e2e.log")"
grep -a "^FAIL\|^DONE" "$W/e2e.log" | cut -c1-700
grep -a "عمليات\|المحرر\|FINISHED\|TIMEOUT" "$W/outside.log"
