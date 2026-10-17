#!/usr/bin/env bash
# يثبّت حزمة المجمّع التي يُبنى المحرر ويُختبر عليها: ينسخ ناتج scripts/build-bundle.sh (من مستودع المجمّع، للقراءة
# فقط) إلى مجلد خارج المستودعين، ومعه لقطة من البرامج المرجعية ومصدر المجمّع (لمقارنة التلوين برموزه)، ثم
# يكتب الإصدار والعقد في src-tauri/meem-bundle.json. الاختبارات والبناء تقرأ من هذه النسخة المثبَّتة، فلا تتأثر
# بما يُعدَّل بعدها في شجرة المجمّع.
#
#   scripts/pin-bundle.sh [مجلد_my_compiler]        (الافتراضي: ../my_compiler)
#
# MEEM_BUNDLES: المجلد الذي تُحفظ فيه النسخ المثبَّتة (الافتراضي: ../.bundles بجوار المحرر).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EDITOR="$(dirname "$HERE")"
COMPILER="$(cd "${1:-$EDITOR/../my_compiler}" && pwd)"
HOME_DIR="${MEEM_BUNDLES:-$EDITOR/../.bundles}"
ARCH="$(uname -m)"; [ "$ARCH" = amd64 ] && ARCH=x86_64
case "$(uname -s)" in Linux*) OS=linux ;; Darwin*) OS=macos ;; *) OS=windows ;; esac
SOURCE="$COMPILER/dist/meem-$OS-$ARCH"
[ -f "$SOURCE/bundle-info.json" ] || { echo "لا حزمة في $SOURCE: ابنِها أولاً بـ scripts/build-bundle.sh في مستودع المجمّع." >&2; exit 1; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$SOURCE/bundle-info.json" "$1"; }
VERSION="$(field version)"; CONTRACT="$(field contract)"; COMMIT="$(field commit)"; DIRTY="$(field dirty)"
NAME="meem-$VERSION-${COMMIT:0:8}-$OS-$ARCH"
DEST="$HOME_DIR/$NAME"
mkdir -p "$HOME_DIR"
if [ -e "$DEST" ]; then echo "النسخة المثبَّتة موجودة: $DEST (احذفها يدوياً إن أردت إعادة تثبيتها)." >&2; exit 1; fi
STAGE="$(mktemp -d "$HOME_DIR/.pin-XXXXXX")"
cp -a "$SOURCE" "$STAGE/bundle"
# البرامج المرجعية ومصدر المجمّع (ملفات بايثون والمكتبة القياسية؛ لاختبار يقارن تلوين المحرر برموز المجمّع) من إيداع
# الحزمة نفسه بـ git archive (قراءة فقط)، لا من الشجرة الحية التي قد تكون تقدّمت بعد بناء الحزمة.
mkdir -p "$STAGE/src/my_compiler"
if git -C "$COMPILER" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
  git -C "$COMPILER" archive "$COMMIT" tests/programs | tar -x -C "$STAGE" && mv "$STAGE/tests/programs" "$STAGE/programs" && rmdir "$STAGE/tests"
  git -C "$COMPILER" archive "$COMMIT" stdlib | tar -x -C "$STAGE/src/my_compiler"
  git -C "$COMPILER" ls-tree --name-only "$COMMIT" | grep '\.py$' | xargs git -C "$COMPILER" archive "$COMMIT" | tar -x -C "$STAGE/src/my_compiler"
  echo "البرامج والمصدر من الإيداع ${COMMIT:0:8}"
else
  echo "الإيداع ${COMMIT:0:8} غير موجود في $COMPILER: البرامج والمصدر من الشجرة الحية" >&2
  cp -r "$COMPILER/tests/programs" "$STAGE/programs"
  cp "$COMPILER"/*.py "$STAGE/src/my_compiler/"
  cp -r "$COMPILER/stdlib" "$STAGE/src/my_compiler/stdlib"
  find "$STAGE/src" -name __pycache__ -type d -prune -exec rm -rf {} +
fi
"$STAGE/bundle/meem" --self-test
mv "$STAGE" "$DEST"
printf '{\n  "version": "%s",\n  "contract": %s,\n  "commit": "%s",\n  "dirty": %s,\n  "name": "%s"\n}\n' \
  "$VERSION" "$CONTRACT" "$COMMIT" "$([ "$DIRTY" = True ] && echo true || echo false)" "$NAME" > "$EDITOR/src-tauri/meem-bundle.json"
echo "ثُبّتت: $DEST"
echo "للاختبارات والتطوير: MEEM_BUNDLE=$DEST/bundle (الافتراضي من src-tauri/meem-bundle.json)"
