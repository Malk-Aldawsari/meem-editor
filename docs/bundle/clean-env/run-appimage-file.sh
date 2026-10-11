#!/bin/bash
# يشغّل ملف AppImage نفسه (لا مجلده المفكوك) في الحاوية النظيفة: يركّب نفسه بـ FUSE للقراءة فقط كما عند المستخدم.
C="$(cd "$(dirname "$0")" && pwd)"
exec podman run --rm --name mce-clean-run --read-only --userns=keep-id --ipc=host --device /dev/fuse --cap-add SYS_ADMIN --security-opt apparmor=unconfined \
  -e DISPLAY="$DISPLAY" -e XAUTHORITY=/xauth -v "${XAUTHORITY:-$HOME/.Xauthority}":/xauth:ro -v /tmp/.X11-unix:/tmp/.X11-unix \
  -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 \
  -v "$C/home":/home/tester -v "$C/proj":/proj -w /proj -v "/home/geef/Desktop/lang/my-code-editor/src-tauri/target-lto/release/bundle/appimage/my-code-editor_0.1.0_amd64.AppImage":/opt/editor.AppImage:ro \
  localhost/mce-clean-fuse "$@"
