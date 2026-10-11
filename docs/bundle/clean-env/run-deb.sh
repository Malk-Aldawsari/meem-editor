#!/bin/bash
# يشغّل المحرر المثبَّت من deb داخل الحاوية النظيفة، ونافذته على خادم العرض الافتراضي للاختبارات (tests/e2e/xserver.sh)،
# لا على شاشة المستخدم أبداً (docs/agent-rules.md). نظام ملفات الحاوية للقراءة فقط.
#   CLEAN=مجلد فيه home/ و proj/   run-deb.sh [أمر]
HERE="$(cd "$(dirname "$0")" && pwd)"
SHOWN="$("$HERE/../../../tests/e2e/xserver.sh" start)" || exit 1
CLEAN="${CLEAN:-$HOME/.cache/mce-e2e/clean}"
exec podman run --rm --name mce-clean-run --read-only --userns=keep-id --network=host \
  -e DISPLAY="$SHOWN" -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 \
  -v "$CLEAN/home":/home/tester -v "$CLEAN/proj":/proj -w /proj \
  localhost/mce-clean "${@:-/usr/bin/my-code-editor}"
