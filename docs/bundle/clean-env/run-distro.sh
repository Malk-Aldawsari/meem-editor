#!/bin/bash
# يشغّل المحرر في حاوية توزيعة نظيفة (Containerfile.distro)، ونافذته على خادم العرض الافتراضي للاختبارات، لا على
# شاشة المستخدم أبداً (docs/agent-rules.md). IMAGE صورة الحاوية؛ APPIMAGE (اختياري) ملف AppImage يُشغَّل بدل deb المثبَّت.
#   IMAGE=localhost/mce-test-jammy CLEAN=مجلد فيه home/ و proj/ [APPIMAGE=ملف] run-distro.sh [أمر]
HERE="$(cd "$(dirname "$0")" && pwd)"
SHOWN="$("$HERE/../../../tests/e2e/xserver.sh" start)" || exit 1
CLEAN="${CLEAN:-$HOME/.cache/mce-e2e/clean}"
EXTRA=()
if [ -n "${APPIMAGE:-}" ]; then
  EXTRA=(--device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined -v "$APPIMAGE":/opt/editor.AppImage:ro)
  DEFAULT=/opt/editor.AppImage
else
  DEFAULT=/usr/bin/my-code-editor
fi
exec podman run --rm --name mce-distro-run --read-only --userns=keep-id --network=host "${EXTRA[@]}" \
  -e DISPLAY="$SHOWN" -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 \
  -v "$CLEAN/home":/home/tester -v "$CLEAN/proj":/proj -w /proj \
  "$IMAGE" "${@:-$DEFAULT}"
