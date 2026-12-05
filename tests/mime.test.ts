// نوع ملفات .م في قاعدة MIME: ملف عربي الاسم بلاحقة .م يُعرف text/x-meem عبر GIO (كما يراه مدير الملفات في GNOME)،
// لا text/plain. القاعدة مؤقتة في مجلد خاص (XDG_DATA_HOME)، فلا تُمسّ قاعدة المستخدم.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const MIME_XML = join(process.cwd(), "src-tauri", "linux", "meem-editor-mime.xml");
const has = (tool: string, arg: string) => spawnSync(tool, [arg]).error === undefined;
const tools = has("update-mime-database", "-v") && has("gio", "--version");

const contentType = (home: string, file: string) => {
  const r = spawnSync("gio", ["info", "-a", "standard::content-type", file], {
    encoding: "utf-8",
    env: { ...process.env, XDG_DATA_HOME: home, XDG_DATA_DIRS: "/usr/share" },
  });
  return /standard::content-type: (\S+)/.exec(r.stdout)?.[1] ?? `(${r.stderr.trim()})`;
};

test("ملف .me يُعرف text/x-meem في GIO، ويغلب text/x-troff-me الذي يأخذ *.me في قاعدة النظام", { skip: !tools }, () => {
  const home = mkdtempSync(join(tmpdir(), "mce-mime-"));
  try {
    mkdirSync(join(home, "mime", "packages"), { recursive: true });
    copyFileSync(MIME_XML, join(home, "mime", "packages", "meem-editor.xml"));
    const update = spawnSync("update-mime-database", [join(home, "mime")], { encoding: "utf-8" });
    assert.equal(update.status, 0, update.stderr);
    for (const name of ["enum.me", "a.me", "a long program name.me", "b.me"]) {
      writeFileSync(join(home, name), "print(1)\n");
      assert.equal(contentType(home, join(home, name)), "text/x-meem", name);
    }
    // لا يمتد إلى ما ليس .م
    for (const name of ["file.mee", "file.txt", "me", "macros.mex"]) {
      writeFileSync(join(home, name), "print(1)\n");
      assert.notEqual(contentType(home, join(home, name)), "text/x-meem", name);
    }
    // والنمط الأصلي باقٍ لمن يقرأ globs2 (KDE وغيرها)
    const globs = readFileSync(join(home, "mime", "globs2"), "utf-8");
    assert.match(globs, /^80:text\/x-meem:\*\.me$/m);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
