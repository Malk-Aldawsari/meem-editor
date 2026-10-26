#!/bin/bash
# يولّد كل أيقونات المحرر من شعارات ميم في branding/ (منسوخة من مستودع الموقع، brand/):
#   - أيقونة التطبيق (النافذة، وشريط المهام، وقائمة التطبيقات، والحزم): src-tauri/icons/ بالأمر tauri icon من
#     branding/meem-editor-logo-pen.png (1024×1024)، وأيقونة الصفحة public/favicon.png.
#   - أيقونة ملفات .م (نوع MIME text/x-meem): src-tauri/linux/mime-icons/ بكل مقاسات hicolor من
#     branding/language-logo.svg (متجه)، بـ inkscape.
# يُشغَّل يدوياً عند تغيّر الشعار؛ الناتج مودَع في git (البناء في الحاوية لا يحتاج inkscape).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

npx tauri icon branding/meem-editor-logo-pen.png -o "$TMP/app" >/dev/null 2>&1
# سطح المكتب وحده: لا android/ ولا ios/
cp "$TMP"/app/*.png "$TMP/app/icon.ico" "$TMP/app/icon.icns" src-tauri/icons/
cp src-tauri/icons/64x64.png public/favicon.png

OUT=src-tauri/linux/mime-icons
mkdir -p "$OUT"
for size in 16 22 24 32 48 64 128 256 512; do
  inkscape branding/language-logo.svg --export-type=png --export-filename="$OUT/text-x-meem-$size.png" \
    --export-width="$size" --export-height="$size" >/dev/null 2>&1
done
cp branding/language-logo.svg "$OUT/text-x-meem.svg"
ls "$OUT"
