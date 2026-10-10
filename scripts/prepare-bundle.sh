#!/usr/bin/env bash
# قبل بناء الإصدار: ينسخ حزمة المجمّع المثبَّتة إلى src-tauri/resources/meem (خارج git) لتُضمَّن موارد في حزمة المحرر.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE="$("$HERE/bundle-path.sh")"
TARGET="$HERE/../src-tauri/resources/meem"
mkdir -p "$(dirname "$TARGET")"
if [ -e "$TARGET" ]; then chmod -R u+w "$TARGET"; find "$TARGET" -mindepth 1 -delete; rmdir "$TARGET"; fi
cp -a "$BUNDLE" "$TARGET"
echo "حزمة المجمّع في الموارد: $(du -sh "$TARGET" | cut -f1) من $BUNDLE"
