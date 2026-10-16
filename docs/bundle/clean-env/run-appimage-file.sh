#!/bin/bash
# يشغّل ملف AppImage نفسه في الحاوية النظيفة (يركّب نفسه بـ FUSE للقراءة فقط)، ونافذته على خادم العرض الافتراضي
# للاختبارات، لا على شاشة المستخدم أبداً (docs/agent-rules.md).
#   CLEAN=مجلد فيه home/ و proj/   APPIMAGE=/مسار/الملف.AppImage   run-appimage-file.sh
HERE="$(cd "$(dirname "$0")" && pwd)"
SHOWN="$("$HERE/../../../tests/e2e/xserver.sh" start)" || exit 1
CLEAN="${CLEAN:-$HOME/.cache/mce-e2e/clean}"
exec podman run --rm --name mce-clean-run --read-only --userns=keep-id --network=host \
  --device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined \
  -e DISPLAY="$SHOWN" -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 \
  -v "$CLEAN/home":/home/tester -v "$CLEAN/proj":/proj -w /proj -v "$APPIMAGE":/opt/editor.AppImage:ro \
  localhost/mce-clean-fuse "${@:-/opt/editor.AppImage}"
