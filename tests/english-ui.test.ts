// الواجهة إنجليزية كلها منذ 0.6.0: لا حرف عربي في نص يراه المستخدم (سلاسل الكود ونص JSX في src وفي رسائل Rust)، خارج
// التعليقات. المستثنى ثلاثة لا يراها المستخدم نصاً: صنف الأرقام العربية في التعابير النمطية، وحروف إيقاف الاسم كما
// يصفها المجمّع، وحروف قياس عرض الخط في الطرفية (لبرامج تطبع العربية).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = process.cwd();
const ARABIC = /[؀-ۿ]/;
const ALLOWED = [/٠-٩۰-۹/, /~،؛؟/, /ب ب ب ب/];

/** أسطر الكود بلا تعليقات: أسطر التعليق كلها تُترك، والتعليق في آخر السطر (بعد فراغ) يُحذف. */
function codeLines(src: string): string[] {
  let inBlock = false;
  return src.split("\n").map((line) => {
    const trimmed = line.trim();
    if (inBlock) {
      if (trimmed.includes("*/")) inBlock = false;
      return "";
    }
    if (trimmed.startsWith("/*")) {
      inBlock = !trimmed.includes("*/");
      return "";
    }
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) return "";
    return line.replace(/\{\/\*.*?\*\/\}/g, "").replace(/\s\/\/\s.*$/, "");
  });
}

function files(dir: string, ext: RegExp, skip: RegExp): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = join(dir, e.name);
    if (skip.test(rel)) return [];
    return e.isDirectory() ? files(rel, ext, skip) : ext.test(e.name) ? [rel] : [];
  });
}

test("لا عربية في نص الواجهة: سلاسل src (عدا e2e) ورسائل Rust (عدا الاختبارات)", () => {
  const found: string[] = [];
  const sources = [
    ...files("src", /\.(ts|tsx|css)$/, /^src\/e2e/).map((f) => [f, readFileSync(join(ROOT, f), "utf-8")]),
    ...files("src-tauri/src", /\.rs$/, /$^/).map((f) => [f, readFileSync(join(ROOT, f), "utf-8").split("#[cfg(test)]")[0]]),
    ["index.html", readFileSync(join(ROOT, "index.html"), "utf-8")],
    ["src-tauri/meem-editor.desktop", readFileSync(join(ROOT, "src-tauri/meem-editor.desktop"), "utf-8")],
    ["src-tauri/tauri.conf.json", readFileSync(join(ROOT, "src-tauri/tauri.conf.json"), "utf-8")],
    // أسماء المكوّنات ورخصها في نافذة «حول»
    ["scripts/collect-licenses.mjs", readFileSync(join(ROOT, "scripts/collect-licenses.mjs"), "utf-8")],
  ];
  for (const [file, src] of sources) {
    codeLines(src).forEach((line, i) => {
      if (ARABIC.test(line) && !ALLOWED.some((a) => a.test(line))) found.push(`${file}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(found, []);
});
