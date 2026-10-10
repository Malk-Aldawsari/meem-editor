#!/bin/bash
# يشغّل المحرر المثبَّت من deb داخل الحاوية النظيفة، ونافذته على شاشة المضيف. نظام ملفات الحاوية للقراءة فقط
# (--read-only): الكتابة في /tmp و /run (في الذاكرة) وبيت المستخدم والمشروع فقط.
C="$(cd "$(dirname "$0")" && pwd)"
exec podman run --rm --name mce-clean-run --read-only --userns=keep-id --ipc=host \
  -e DISPLAY="$DISPLAY" -e XAUTHORITY=/xauth -v "${XAUTHORITY:-$HOME/.Xauthority}":/xauth:ro -v /tmp/.X11-unix:/tmp/.X11-unix \
  -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 -e WEBKIT_DISABLE_DMABUF_RENDERER=1 -e LIBGL_ALWAYS_SOFTWARE=1 \
  -v "$C/home":/home/tester -v "$C/proj":/proj -w /proj \
  localhost/mce-clean "$@"
