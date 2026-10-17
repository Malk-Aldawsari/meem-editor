#!/usr/bin/env bash
# يشغّل أمر بناء ثقيلاً بإعدادات تخفّف الذاكرة ويقيسه: الزمن، وذروة الذاكرة المقيمة (RSS) لكل عملياته معاً، وأدنى
# ذاكرة متاحة في الجهاز أثناءه، وهل رفع النظام عملية لنفاد الذاكرة (عدّاد oom_kill في /proc/vmstat).
#
#   scripts/measure-build.sh وصف -- أمر ...
#
# الإعدادات: cargo بخيط واحد (CARGO_BUILD_JOBS=1)، وبناء الاختبار بلا معلومات تنقيح (CARGO_PROFILE_TEST_DEBUG=0)،
# والإصدار بلا LTO (في Cargo.toml). الربط بـ rust-lld الذي يستعمله Rust افتراضياً على لينكس x86-64.
# النتيجة سطر في $MEASURE_LOG (الافتراضي ~/.cache/mce-e2e/build-measure.log) وعلى الشاشة. رمز الخروج رمز الأمر،
# أو 99 إن رفع النظام عملية لنفاد الذاكرة أثناءه.
set -u
LABEL="$1"; shift
[ "${1:-}" = "--" ] && shift
LOG="${MEASURE_LOG:-$HOME/.cache/mce-e2e/build-measure.log}"
mkdir -p "$(dirname "$LOG")"
export CARGO_BUILD_JOBS=1 CARGO_PROFILE_TEST_DEBUG=0

oom() { awk '/^oom_kill /{print $2}' /proc/vmstat; }
avail() { awk '/^MemAvailable:/{print int($2/1024)}' /proc/meminfo; }
oom_before=$(oom); start_avail=$(avail); min_avail=$start_avail; peak=0
start=$(date +%s.%N)
setsid "$@" &
pid=$!
sid=$(ps -o sid= -p "$pid" | tr -d ' ')
while kill -0 "$pid" 2>/dev/null; do
  rss=$(ps -o rss= -s "$sid" 2>/dev/null | awk '{s+=$1} END {print int(s/1024)}')
  [ "${rss:-0}" -gt "$peak" ] && peak=$rss
  a=$(avail); [ "$a" -lt "$min_avail" ] && min_avail=$a
  sleep 0.5
done
wait "$pid"; code=$?
seconds=$(echo "$(date +%s.%N) - $start" | bc | xargs printf '%.0f')
oom_after=$(oom)
killed=$((oom_after - oom_before))
line="$(date '+%F %T') | $LABEL | خروج $code | $seconds ث | ذروة RSS ${peak} ميغابايت | المتاح: في البدء ${start_avail}، الأدنى ${min_avail} ميغابايت | OOM: $killed"
echo "$line" | tee -a "$LOG"
if [ "$killed" -gt 0 ]; then
  echo "رفع النظام $killed عملية لنفاد الذاكرة أثناء «$LABEL» (oom_kill من $oom_before إلى $oom_after)." >&2
  exit 99
fi
exit "$code"
