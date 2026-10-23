#!/usr/bin/env bash
# يثبّت حزمة المجمّع التي يُبنى المحرر ويُختبر عليها: ينسخ ناتج scripts/build-bundle.sh (من مستودع المجمّع، للقراءة
# فقط) إلى مجلد خارج المستودعين، ومعه لقطة من البرامج المرجعية ومصدر المجمّع (لمقارنة التلوين برموزه)، ثم
# يكتب الإصدار والعقد في src-tauri/meem-bundle.json. الاختبارات والبناء تقرأ من هذه النسخة المثبَّتة، فلا تتأثر
# بما يُعدَّل بعدها في شجرة المجمّع.
#
#   scripts/pin-bundle.sh [مجلد_my_compiler]        (الافتراضي: ../my_compiler)
#   scripts/pin-bundle.sh --archive ملف.tar.xz --sha256 التجزئة [--tree-sha256 تجزئة_الشجرة] [مجلد_my_compiler]
#
# الصيغة الثانية لحزمة إصدار (docs/release-X.md في مستودع المجمّع): يتحقق من SHA-256 للأرشيف قبل أي شيء، ويفكّه في
# مجلد جديد، ويتحقق من تجزئة الشجرة إن أُعطيت (sha256sum لكل ملف بترتيب LC_ALL=C)، ثم يثبّت المجلد المفكوك ويكتب
# اسم الأرشيف وتجزئته وحجمه في meem-bundle.json. لا يُثبَّت شيء إن لم تطابق التجزئة.
#
# MEEM_BUNDLES: المجلد الذي تُحفظ فيه النسخ المثبَّتة (الافتراضي: ../.bundles بجوار المحرر).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EDITOR="$(dirname "$HERE")"
ARCHIVE=""; WANT_SHA=""; WANT_TREE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --archive) ARCHIVE="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"; shift 2 ;;
    --sha256) WANT_SHA="$2"; shift 2 ;;
    --tree-sha256) WANT_TREE="$2"; shift 2 ;;
    *) break ;;
  esac
done
COMPILER="$(cd "${1:-$EDITOR/../my_compiler}" && pwd)"
HOME_DIR="${MEEM_BUNDLES:-$EDITOR/../.bundles}"
ARCH="$(uname -m)"; [ "$ARCH" = amd64 ] && ARCH=x86_64
case "$(uname -s)" in Linux*) OS=linux ;; Darwin*) OS=macos ;; *) OS=windows ;; esac
SOURCE="$COMPILER/dist/meem-$OS-$ARCH"
mkdir -p "$HOME_DIR"
UNPACKED=""
if [ -n "$ARCHIVE" ]; then
  [ -n "$WANT_SHA" ] || { echo "--archive يتطلب --sha256 (من وثيقة الإصدار)." >&2; exit 1; }
  GOT_SHA="$(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
  if [ "$GOT_SHA" != "$WANT_SHA" ]; then
    echo "SHA-256 للأرشيف لا يطابق: المتوقع $WANT_SHA والفعلي $GOT_SHA. لم يُثبَّت شيء." >&2; exit 2
  fi
  ARCHIVE_SIZE="$(stat -c %s "$ARCHIVE")"
  UNPACKED="$(mktemp -d "$HOME_DIR/.unpack-XXXXXX")"
  tar -xJf "$ARCHIVE" -C "$UNPACKED"
  TOP="$(find "$UNPACKED" -mindepth 1 -maxdepth 1 -type d)"
  [ "$(echo "$TOP" | wc -l)" = 1 ] || { echo "الأرشيف لا يحوي مجلداً واحداً." >&2; rm -rf "$UNPACKED"; exit 1; }
  TREE_SHA="$(cd "$UNPACKED" && find "$(basename "$TOP")" -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)"
  if [ -n "$WANT_TREE" ] && [ "$TREE_SHA" != "$WANT_TREE" ]; then
    echo "تجزئة الشجرة المفكوكة لا تطابق: المتوقع $WANT_TREE والفعلي $TREE_SHA. لم يُثبَّت شيء." >&2; rm -rf "$UNPACKED"; exit 2
  fi
  SOURCE="$TOP"
  echo "الأرشيف $(basename "$ARCHIVE"): SHA-256 يطابق، $ARCHIVE_SIZE بايت؛ الشجرة $TREE_SHA"
fi
[ -f "$SOURCE/bundle-info.json" ] || { echo "لا حزمة في $SOURCE: ابنِها أولاً بـ scripts/build-bundle.sh في مستودع المجمّع." >&2; exit 1; }
field() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$SOURCE/bundle-info.json" "$1"; }
VERSION="$(field version)"; CONTRACT="$(field contract)"; COMMIT="$(field commit)"; DIRTY="$(field dirty)"
NAME="meem-$VERSION-${COMMIT:0:8}-$OS-$ARCH"
DEST="$HOME_DIR/$NAME"
if [ -e "$DEST" ]; then echo "النسخة المثبَّتة موجودة: $DEST (احذفها يدوياً إن أردت إعادة تثبيتها)." >&2; exit 1; fi
STAGE="$(mktemp -d "$HOME_DIR/.pin-XXXXXX")"
if [ -n "$UNPACKED" ]; then mv "$SOURCE" "$STAGE/bundle"; rm -rf "$UNPACKED"; else cp -a "$SOURCE" "$STAGE/bundle"; fi
# البرامج المرجعية ومصدر المجمّع (ملفات بايثون والمكتبة القياسية؛ لاختبار يقارن تلوين المحرر برموز المجمّع) من إيداع
# الحزمة نفسه بـ git archive (قراءة فقط)، لا من الشجرة الحية التي قد تكون تقدّمت بعد بناء الحزمة.
mkdir -p "$STAGE/src/my_compiler"
if git -C "$COMPILER" cat-file -e "$COMMIT^{commit}" 2>/dev/null; then
  git -C "$COMPILER" archive "$COMMIT" tests/programs | tar -x -C "$STAGE" && mv "$STAGE/tests/programs" "$STAGE/programs" && rmdir "$STAGE/tests"
  git -C "$COMPILER" archive "$COMMIT" stdlib | tar -x -C "$STAGE/src/my_compiler"
  git -C "$COMPILER" ls-tree --name-only "$COMMIT" | grep '\.py$' | xargs git -C "$COMPILER" archive "$COMMIT" | tar -x -C "$STAGE/src/my_compiler"
  # الكتاب المرجعي (docs/handbook) إن وُجد في الإيداع: أمثلته تُقارَن بتلوين المحرر في الاختبارات
  if git -C "$COMPILER" cat-file -e "$COMMIT:docs/handbook" 2>/dev/null; then
    git -C "$COMPILER" archive "$COMMIT" docs/handbook | tar -x -C "$STAGE" && mv "$STAGE/docs/handbook" "$STAGE/handbook" && rmdir "$STAGE/docs"
  fi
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
ARCHIVE_FIELDS=""
if [ -n "$ARCHIVE" ]; then
  ARCHIVE_FIELDS="$(printf ',\n  "archive": "%s",\n  "archive_sha256": "%s",\n  "archive_size": %s,\n  "tree_sha256": "%s"' \
    "$(basename "$ARCHIVE")" "$GOT_SHA" "$ARCHIVE_SIZE" "$TREE_SHA")"
fi
printf '{\n  "version": "%s",\n  "contract": %s,\n  "commit": "%s",\n  "dirty": %s,\n  "name": "%s"%s\n}\n' \
  "$VERSION" "$CONTRACT" "$COMMIT" "$([ "$DIRTY" = True ] && echo true || echo false)" "$NAME" "$ARCHIVE_FIELDS" > "$EDITOR/src-tauri/meem-bundle.json"
echo "ثُبّتت: $DEST"
echo "للاختبارات والتطوير: MEEM_BUNDLE=$DEST/bundle (الافتراضي من src-tauri/meem-bundle.json)"
