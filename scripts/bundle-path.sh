#!/usr/bin/env bash
# يطبع مسار مجلد حزمة المجمّع المثبَّتة: MEEM_BUNDLE إن حُدّد، وإلا ‎../.bundles/<name>/bundle‎ من src-tauri/meem-bundle.json.
# يفشل برسالة إن لم تكن موجودة أو كان إصدارها أو عقدها غير المثبَّت. MEEM_BUNDLE_ANY_VERSION=1 مع MEEM_BUNDLE: يقبل
# إصداراً آخر بالعقد نفسه، لفحص توافق المحرر مع مجمّع أحدث دون تثبيته (البناء يبقى على المثبَّت: build.rs).
set -euo pipefail
EDITOR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PIN="$EDITOR/src-tauri/meem-bundle.json"
pin() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ""))' "$PIN" "$1"; }
BUNDLE="${MEEM_BUNDLE:-${MEEM_BUNDLES:-$EDITOR/../.bundles}/$(pin name)/bundle}"
EXE=meem; case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) EXE=meem.exe ;; esac
if [ ! -x "$BUNDLE/$EXE" ] || [ ! -f "$BUNDLE/bundle-info.json" ]; then
  echo "لا حزمة مجمّع في $BUNDLE. ابنِها (scripts/build-bundle.sh في مستودع المجمّع) ثم ثبّتها (scripts/pin-bundle.sh)، أو حدّد MEEM_BUNDLE." >&2; exit 1
fi
got() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$BUNDLE/bundle-info.json" "$1"; }
if [ "${MEEM_BUNDLE_ANY_VERSION:-}" = 1 ] && [ -n "${MEEM_BUNDLE:-}" ] && [ "$(got contract)" = "$(pin contract)" ]; then
  echo "تنبيه: الحزمة في $BUNDLE بالإصدار $(got version)، والمثبَّت $(pin version) (MEEM_BUNDLE_ANY_VERSION=1)." >&2
elif [ "$(got version)" != "$(pin version)" ] || [ "$(got contract)" != "$(pin contract)" ]; then
  echo "الحزمة في $BUNDLE بالإصدار $(got version) والعقد $(got contract)، والمثبَّت الإصدار $(pin version) والعقد $(pin contract)." >&2; exit 1
fi
(cd "$BUNDLE" && pwd)
