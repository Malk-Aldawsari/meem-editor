# Meem Editor 0.6.0 for Linux

Meem Editor (technical name `meem-editor`, ID `org.meemlang.editor`) with the Meem compiler **0.18.1+fdbbcf3**
bundled: running programs and building standalone executables needs no Python, C compiler or linker on the machine.
What changed is in [../CHANGELOG.md](../CHANGELOG.md) and [../docs/release-0.6.0/notes.md](../docs/release-0.6.0/notes.md).

## Files

| File | Size in bytes | SHA-256 |
|---|---|---|
| `meem-editor_0.6.0_amd64.deb` | 78193584 (74.57 MiB) | `e5941192f2ae473520595d5949407898b701db30fbea4407abc98eb08c275282` |
| `meem-editor_0.6.0_amd64.AppImage` | 146582008 (139.79 MiB) | `37aaa3312a65a8c7a61b3696005c905e346d53f52d8b5a945d4d597e7637e16b` |

Check them with `sha256sum -c SHA256SUMS` in this folder.

| | |
|---|---|
| Editor version | 0.6.0 |
| Bundled Meem | `meem 0.18.1+fdbbcf3` (tools contract 2), from `meem-0.18.1-linux-x86_64.tar.xz` (SHA-256 `a9ed5d97…7ce13`) |
| Architecture | Linux x86_64 (amd64) only |
| glibc | **2.35 or newer** (the editor needs up to 2.34, the bundled compiler 2.35): Ubuntu 22.04, Debian 12 and later |
| Bundled licenses | 14 files for the compiler's components, and the licenses of the editor's components, all in the About window |

## Requirements and installation

- **deb** (Ubuntu, Debian): `sudo apt install ./meem-editor_0.6.0_amd64.deb`. It depends on `libwebkit2gtk-4.1-0` and
  `libgtk-3-0` from the distribution. Installed size: 204 MiB. It installs `/usr/bin/meem-editor`, the "Meem Editor"
  menu entry (`meem-editor.desktop`) with its icon, and the file type `text/x-meem` for `.me` files with the Meem
  language logo as its icon in every hicolor size (the MIME database is updated on install and removal). The type is
  linked to the editor (`MimeType=text/x-meem;`): `meem-editor file.me` opens the file, in the running window if
  there is one, and `xdg-mime query default text/x-meem` is the editor. `*.me` is also claimed by `text/x-troff-me`
  in the shared MIME database; Meem's pattern has a higher weight (80), so GIO-based file managers (GNOME) show `.me`
  files as Meem source.
- **AppImage** (any distribution with glibc 2.35+ and the GUI libraries): `chmod +x`, then run it. It needs
  `libfuse2` (or run it with `--appimage-extract-and-run`). It carries the same `text/x-meem` definition and logo
  icons, which AppImage integration tools (appimaged, AppImageLauncher) can register; the AppImage alone does not
  change the system.
- License: `/usr/share/doc/meem-editor/LICENSE` (the Meem License; the Arabic text is the authoritative one) and
  `LICENSE.en` (an English translation for guidance), which the About window shows.
- Settings are in `~/.config/meem-editor`, interface data in `~/.local/share/meem-editor`, with `logs/` (the crash
  log, local and never sent) and `recovery/` (copies of unsaved work, emptied on a clean close).
- The editor does not connect to the network: the Cairo font is bundled (SIL OFL 1.1, text in About). The only
  connection is the "Explain" button next to a message ID, which opens meemlang.org in your browser when you click it.
- Without graphics acceleration (a virtual machine or a container) the editor switches to software rendering itself.
- Windows and macOS: not available (there is no Meem compiler for them yet).

## How it was built and tested

- Built in an Ubuntu 22.04 container (`scripts/build-release-container.sh`, `docs/bundle/build-env/Containerfile`),
  single-threaded and without LTO.
- Tested in two clean containers on a virtual display (`docs/bundle/clean-env/verify-release.sh`): Ubuntu 22.04
  (glibc 2.35) and Debian 12 (glibc 2.36) from their official images, the deb installed with `apt` from scratch, with
  no Python or C compiler; both packages in each. And with no network at all (`--network=none`,
  `verify-offline.sh`): it starts, runs and builds.
