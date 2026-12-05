#!/bin/bash
# يراقب سجل السيناريو وينفّذ ما يلزم من خارج التطبيق: التعديلات الخارجية على الملفات، عدّ عمليات
# البرنامج الجاري، لقطات النافذة، وطلب إغلاقها (كزر ✕).
W="$1"; HERE="$(cd "$(dirname "$0")" && pwd)"
LOG="$W/e2e.log"; OUT="$W/outside.log"; PROJ="$W/proj"
: > "$OUT"; seen=0; deadline=$((SECONDS + 1320))
# القاعدة (docs/agent-rules.md): كل ما هنا يجري على خادم العرض الافتراضي وحده، وفيه نافذة المحرر فقط
case "$DISPLAY" in 127.0.0.1:*) ;; *) echo "REFUSED: DISPLAY=$DISPLAY ليس خادم العرض الافتراضي" >> "$OUT"; exit 3 ;; esac
# كل تشغيل يبدأ بتخطيط US (اختبار التخطيط العربي يغيّره على هذا الخادم المشترك بين التشغيلات)
setxkbmap -display "$DISPLAY" us 2>/dev/null
xwin() { /usr/bin/python3 "$HERE/xwin.py" "$@"; }
# اللقطة لنافذة المحرر وحدها (برقمها)، ولا تُحفظ إن كانت النافذة لا ترسم شيئاً (لون واحد).
# قبلها يُبعد المؤشر عن النافذة ويُنتظر إغلاق تلميح GTK (title): «import -window» يقرأ ما يغطيه التلميح أسود
shot() {
  id=$(xwin id 2>/dev/null) || return
  xwin unhover >> "$OUT" 2>&1
  import -window "$id" "$W/shots/.capture.png" 2>/dev/null || return
  if [ "$(convert "$W/shots/.capture.png" -format '%[fx:standard_deviation<0.002?1:0]' info: 2>/dev/null)" = 1 ]; then
    rm -f "$W/shots/.capture.png"; echo "BLANK-WINDOW $1" >> "$OUT"; return
  fi
  mv "$W/shots/.capture.png" "$W/shots/$1.png" && echo "SCREENSHOT $1.png" >> "$OUT"
}
running() { pgrep -fc 'meem loop.me'; }
while [ $SECONDS -lt $deadline ]; do
  if [ -f "$LOG" ]; then
    total=$(wc -l < "$LOG")
    while [ $seen -lt $total ]; do
      seen=$((seen + 1)); line=$(sed -n "${seen}p" "$LOG")
      case "$line" in
        "START "*)
          sleep 0.3; xwin resize 1340 730 >> "$OUT" 2>&1; sleep 1.2; shot startup
          # نافذة فارغة: يتوقف التشغيل كله (لا تجريب بالنقر)، والسبب يُسأل عنه صاحب المشروع
          if grep -q "^BLANK-WINDOW" "$OUT"; then xwin close >> "$OUT" 2>&1; echo FINISHED >> "$OUT"; exit 4; fi ;;
        "SHOT "*) shot "${line#SHOT }" ;;
        "DONE-NOMEEM") sleep 1; xwin close >> "$OUT" 2>&1; echo FINISHED >> "$OUT"; exit 0 ;;
        "RESIZE "*) xwin resize ${line#RESIZE } >> "$OUT" 2>&1 ;;
        "XKBMAP "*)
          # تخطيط لوحة المفاتيح على خادم العرض الافتراضي وحده (setxkbmap من المضيف يرسل الخريطة إلى ذلك الخادم)
          setxkbmap -display "$DISPLAY" ${line#XKBMAP } >> "$OUT" 2>&1
          echo "XKBMAP ${line#XKBMAP }: $(setxkbmap -display "$DISPLAY" -query 2>&1 | grep layout | tr -s ' ')" >> "$OUT" ;;
        "XCODES "*) /usr/bin/python3 "$HERE/xinput.py" codes "${line#XCODES }" >> "$OUT" 2>&1 ;;
        "XKEY "*) /usr/bin/python3 "$HERE/xinput.py" key "${line#XKEY }" >> "$OUT" 2>&1 ;;
        "XMOVE "*) /usr/bin/python3 "$HERE/xinput.py" move ${line#XMOVE } >> "$OUT" 2>&1 ;;
        "XDRAG "*) /usr/bin/python3 "$HERE/xinput.py" drag ${line#XDRAG } >> "$OUT" 2>&1 ;;
        "XCLIP "*) echo "CLIPBOARD ${line#XCLIP }: $(xclip -o -selection clipboard 2>/dev/null)" >> "$OUT" ;;
        "PROCS "*) set -- ${line#PROCS }; tag=$1; shift; echo "PROCS $tag: $(pgrep -fc "$*")" >> "$OUT" ;;
        "WAIT external.me"*)
          marker=${line#WAIT external.me }
          printf 'print("%s")\n' "$marker" > "$PROJ/external.me"; echo "EXTERNAL-EDIT $marker" >> "$OUT" ;;
        "CHECKPOINT loop-running")
          sleep 1; echo "loop-running: عمليات البرنامج = $(running)" >> "$OUT"; shot running ;;
        "CHECKPOINT flood-running") shot flood ;;
        "CHECKPOINT loop-stopped"|"CHECKPOINT flood-stopped")
          sleep 0.5; echo "${line#CHECKPOINT }: عمليات البرنامج = $(running)" >> "$OUT" ;;
        "PASS الإدخال الجاهز"*) shot preset ;;
        "PASS برنامج فيه تحذير"*) shot warnings ;;
        "PASS برنامج ينهار"*) shot crash ;;
        "WAIT-CLOSE 1")
          echo "قبل طلب الإغلاق 1: القرص b.me = $(tr '\n' ' ' < "$PROJ/b.me")" >> "$OUT"
          xwin close >> "$OUT" 2>&1; sleep 0.8; shot close-modal
          echo "بعد طلب الإغلاق 1: المحرر يعمل = $(pgrep -fc 'target/debug/meem-editor')" >> "$OUT" ;;
        "WAIT-CLOSE 2")
          sleep 1; echo "قبل طلب الإغلاق 2: عمليات البرنامج = $(running)" >> "$OUT"
          xwin close >> "$OUT" 2>&1 ;;
        "CHECKPOINT closing-with-running-program")
          sleep 3
          echo "بعد الإغلاق: المحرر يعمل = $(pgrep -fc 'target/debug/meem-editor')، عمليات البرنامج = $(running)" >> "$OUT"
          echo "بعد الإغلاق: القرص b.me = $(tr '\n' ' ' < "$PROJ/b.me")" >> "$OUT"
          echo FINISHED >> "$OUT"; exit 0 ;;
      esac
    done
  fi
  sleep 0.2
done
echo TIMEOUT >> "$OUT"
setxkbmap -display "$DISPLAY" us 2>/dev/null
