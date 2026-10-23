#!/usr/bin/env bash
# يبني deb و AppImage داخل حاوية Ubuntu 22.04 (docs/bundle/build-env/Containerfile) فيصلحان لـ glibc 2.35 وما بعده.
# البناء بإعدادات الذاكرة المخففة (خيط واحد، بلا LTO) ويُقاس بـ scripts/measure-build.sh. مجلد البناء منفصل عن
# مجلد الجهاز: ~/.cache/mce-build/target-jammy (والحزم في release/bundle/ داخله).
#
#   scripts/build-release-container.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EDITOR="$(dirname "$HERE")"
LANG_DIR="$(dirname "$EDITOR")"
CACHE="${MCE_BUILD_CACHE:-$HOME/.cache/mce-build}"
mkdir -p "$CACHE/target-jammy" "$CACHE/cargo-home" "$CACHE/home/.cache"
podman build -q -t localhost/mce-build-jammy -f "$EDITOR/docs/bundle/build-env/Containerfile" "$EDITOR/docs/bundle/build-env" >/dev/null
# أدوات تحزيم AppImage (linuxdeploy) من ذاكرة tauri المؤقتة على الجهاز إن وُجدت، فلا تُنزَّل من جديد
[ -d "$HOME/.cache/tauri" ] && cp -a "$HOME/.cache/tauri" "$CACHE/home/.cache/" 2>/dev/null || true
exec "$HERE/measure-build.sh" "الإصدار في حاوية Ubuntu 22.04 (-j1، بلا LTO)" -- \
  podman run --rm --userns=keep-id --network=host \
    -v "$LANG_DIR/my-code-editor":/work/my-code-editor -v "$LANG_DIR/.bundles":/work/.bundles:ro \
    -v "$CACHE/target-jammy":/target -v "$CACHE/cargo-home":/cargo-home -v "$CACHE/home":/home/builder \
    -e HOME=/home/builder -e CARGO_HOME=/cargo-home -e CARGO_TARGET_DIR=/target -e RUSTUP_HOME=/opt/rustup \
    -e CARGO_BUILD_JOBS=1 -e APPIMAGE_EXTRACT_AND_RUN=1 -e NO_STRIP=0 \
    -w /work/my-code-editor localhost/mce-build-jammy \
    bash -c 'export PATH=/opt/cargo/bin:$PATH && npm run build:app -- --bundles deb,appimage'
