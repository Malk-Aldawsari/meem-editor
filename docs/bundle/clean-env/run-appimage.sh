#!/bin/bash
# يشغّل محتوى AppImage (مجلده AppDir مركَّباً للقراءة فقط، كما يركّبه AppImage نفسه) داخل الحاوية النظيفة.
C="$(cd "$(dirname "$0")" && pwd)"
exec podman run --rm --name mce-clean-run --read-only --userns=keep-id --ipc=host \
  -e DISPLAY="$DISPLAY" -e XAUTHORITY=/xauth -v "${XAUTHORITY:-$HOME/.Xauthority}":/xauth:ro -v /tmp/.X11-unix:/tmp/.X11-unix \
  -e HOME=/home/tester -e SHELL=/bin/bash -e LANG=C.UTF-8 -e WEBKIT_DISABLE_DMABUF_RENDERER=1 -e LIBGL_ALWAYS_SOFTWARE=1 -e APPDIR=/app \
  -v "$C/home":/home/tester -v "$C/proj":/proj -w /proj -v "/home/geef/Desktop/lang/my-code-editor/src-tauri/target/release/bundle/appimage/my-code-editor.AppDir":/app:ro \
  localhost/mce-clean-base /app/AppRun
