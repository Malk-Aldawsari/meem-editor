# Meem Editor 0.6.0 — release notes

> Released 2026-12-05, tag `v0.6.0`. Details in [../../CHANGELOG.md](../../CHANGELOG.md); the packages are in
> [../../release/](../../release/) with `SHA256SUMS`.

Meem Editor for Linux x86_64, with the Meem compiler **0.18.1+fdbbcf3** bundled (instead of 0.17.3), from
`meem-0.18.1-linux-x86_64.tar.xz` (SHA-256 `a9ed5d97ab843b62dd1290dda8b2b185e344d36ec17d34006fd6363aa9b7ce13`).

## What is new

### An English editor for an English language

Meem is written in English since 0.18, and so is the editor:

- The whole interface is in English: menus, buttons, messages, settings, dialogs, templates, examples, help, the
  keyboard shortcuts window, the About window and the desktop entry ("Meem Editor").
- The window runs left to right: the file tree, editor, terminal and panels. Arabic is no longer offered as an
  interface language.
- **Arabic text in your programs still shows correctly.** A string, character literal or comment that holds Arabic
  is isolated inside the left-to-right code: it reads right to left between its quotes and keeps its place among the
  code around it, so `print("مرحبا" + "عالم")` shows its two strings in the order they were written.

### The Meem 0.18 syntax

- Source files are `.me`.
- Comments: `//` for a line, `/* ... */` for a block (blocks nest), `///` for documentation, and `#!` on the first
  line. Highlighting, completion, the outline, go to definition (F12) and rename (F2) understand all of them.
- **Toggle comment (Ctrl+/)** adds and removes `//`.
- `?` marks an optional type, `elif` is highlighted, and the type arguments of generic built-ins come from the
  compiler.
- Templates and completion use the new keywords and types (`func`, `struct`, `i64`, `f64`, `iferr`, ...).
- Compiler messages, runtime errors and clickable locations are read in the 0.18 wording (`[semantic error E0138]`,
  `[runtime error E0429] line 6:8 - ...`, `file.me:3:5`, `file.me, line 3`).

### The language logo for Meem files

- The file tree and the editor tabs show the Meem language logo next to `.me` files instead of a generic green
  icon.
- The system file type `text/x-meem` (installed by the deb package, and now carried in the AppImage for its
  integration tools) uses the same logo. Its `*.me`
  pattern has weight 80, because the shared MIME database also gives `*.me` to `text/x-troff-me`.
- The application icon is unchanged.

![The file tree and the tabs show the Meem language logo next to .me files](xvfb-meem-logo-tree-tabs.png)

*Screenshot from the interface scenario on a virtual display (Xvfb).*

## Packages

| File | SHA-256 |
|---|---|
| `meem-editor_0.6.0_amd64.deb` | `e5941192f2ae473520595d5949407898b701db30fbea4407abc98eb08c275282` |
| `meem-editor_0.6.0_amd64.AppImage` | `37aaa3312a65a8c7a61b3696005c905e346d53f52d8b5a945d4d597e7637e16b` |

## Tested

- Unit tests: 124 of 124. Rust tests: 49 of 49.
- Interface scenario on a virtual display (Xvfb in a container): 78 of 78, and the 41 multi-file acceptance programs
  give the same diagnostics in the editor as the compiler. Terminal scenario 14 of 14, crash and recovery 8 of 8,
  no compiler 3 of 3.
- The deb and the AppImage in clean Ubuntu 22.04 and Debian 12 containers: the window, the menu entry and icons, the
  `text/x-meem` type with weight 80 (and in the AppImage), opening a file from a second launch, the bundled
  `meem 0.18.1+fdbbcf3`, running two examples and a standalone build with output matching the reference, typing with
  an Arabic keyboard layout in the editor and the terminal, and the message ID of a diagnostic. And with no network.

## Upgrading from 0.5

- Programs written for Meem 0.17 (Arabic syntax, `.م` files) do not run on 0.18. The compiler ships a converter,
  `scripts/ar2en.py`, in its source repository.
- Settings are kept. The terminal side setting is ignored: the terminal is always on the left-to-right layout.

## Known limits

- Linux x86_64 only, glibc 2.35 or newer (Ubuntu 22.04, Debian 12 and later).
- Arabic program output in the terminal is drawn left to right in cells; the letters are joined by the browser, but
  a full right-to-left terminal line is no longer laid out from the right.
