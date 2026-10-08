#!/bin/bash
# تجربة الطرفية (spike): يشغّل صفحة التجربة مع سكربت الحالات التسع، ويلتقط لقطة النافذة عند كل سطر SHOT.
#   tests/spike/run.sh مجلد_عمل        (اللقطات في مجلد_عمل/shots، والسجل في مجلد_عمل/spike.log)
# المجمّع يُستعمل للقراءة والتشغيل فقط، من MIM_COMPILER_ROOT (الافتراضي: المجلد الأب للمحرر).
HERE="$(cd "$(dirname "$0")" && pwd)"
EDITOR_ROOT="$(cd "$HERE/../.." && pwd)"
ROOT="${MIM_COMPILER_ROOT:-$(cd "$EDITOR_ROOT/.." && pwd)}"
PY="${MIM_PYTHON:-$ROOT/.env/bin/python}"
W="${1:?مجلد العمل}"
mkdir -p "$W/spike" "$W/shots" "$W/cfg"
rm -f "$W"/shots/*.png "$W/spike.log" "$W"/clip-*.txt "$W/xinput.log"
printf 'قبل-التجربة' | xclip -i -selection clipboard 2>/dev/null
cd "$W/spike" || exit 1
printf 'اطبع("مرحبا بالعالم")\n' > عربي.م
printf 'اطبع("العدد 42 من items يساوي 3.14 تقريبا")\nاطبع("ملف main.م سطر 12: خطأ في الدالة print")\n' > مختلط.م
printf 'اسم = اقرأ("ما اسمك؟ ")\nاطبع("اهلا يا ", اسم, " — تم")\n' > قراءة.م
printf 'mim() { PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="%s" "%s" -m my_compiler.main "$@"; }\n' "$ROOT" "$PY" > env.sh

xwin() { /usr/bin/python3 "$EDITOR_ROOT/tests/e2e/xwin.py" "$@"; }
(
  seen=0; deadline=$((SECONDS + 600))
  while [ $SECONDS -lt $deadline ]; do
    if [ -f "$W/spike.log" ]; then
      total=$(wc -l < "$W/spike.log")
      while [ $seen -lt $total ]; do
        seen=$((seen + 1)); line=$(sed -n "${seen}p" "$W/spike.log")
        case "$line" in
          "START "*) sleep 0.3; xwin resize 1340 730 > /dev/null 2>&1 ;;
          "RESIZE "*) set -- ${line#RESIZE }; xwin resize "$1" "$2" > /dev/null 2>&1 ;;
          "XKEY "*) /usr/bin/python3 "$HERE/xinput.py" key "${line#XKEY }" >> "$W/xinput.log" 2>&1 ;;
          "XDRAG "*) /usr/bin/python3 "$HERE/xinput.py" drag ${line#XDRAG } >> "$W/xinput.log" 2>&1 ;;
          "XCLIP "*) xclip -o -selection clipboard > "$W/clip-${line#XCLIP }.txt" 2>/dev/null ;;
          "SHOT "*) id=$(xwin id 2>/dev/null) && import -window "$id" "$W/shots/${line#SHOT }.png" 2>/dev/null ;;
          "DONE") sleep 1; xwin close > /dev/null 2>&1; exit 0 ;;
        esac
      done
    fi
    sleep 0.15
  done
) &
cd "$EDITOR_ROOT" || exit 1
MCE_CONFIG_DIR="$W/cfg" MCE_E2E_LOG="$W/spike.log" VITE_TERMINAL_SPIKE=1 VITE_SPIKE_AUTO=1 VITE_SPIKE_CWD="$W/spike" \
  timeout 560 npm run tauri dev > "$W/tauri.log" 2>&1
echo "tauri dev exit=$?"
grep -a "^RAN\|^ERROR\|^NOTE" "$W/spike.log"
for f in "$W"/clip-*.txt; do [ -f "$f" ] && echo "CLIPBOARD $(basename "$f"): $(cat "$f")"; done
cat "$W/xinput.log" 2>/dev/null | tr '\n' ' '; echo
ls "$W/shots" | wc -l
