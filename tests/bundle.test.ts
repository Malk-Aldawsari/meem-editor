// حزمة المجمّع المضمَّنة: تعمل من موقع للقراءة فقط (كتطبيق مثبَّت أو AppImage)، ولا تكتب شيئاً خارج المجلد المؤقت.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MEEM, tables } from "./helpers";
import { commonTypes } from "../src/language/info";

const BUNDLE = process.env.MEEM_BUNDLE ?? "";
const bwrap = spawnSync("bwrap", ["--version"]).status === 0;

test("الحزمة فيها ما يحتاجه المحرر: المنفِّذ، معلومات الحزمة، NOTICE والرخص", { skip: !BUNDLE }, () => {
  const info = JSON.parse(readFileSync(join(BUNDLE, "bundle-info.json"), "utf-8"));
  const pin = JSON.parse(readFileSync(join(process.cwd(), "src-tauri", "meem-bundle.json"), "utf-8"));
  // حزمة بإصدار آخر لفحص التوافق قبل التثبيت (MEEM_BUNDLE_ANY_VERSION=1، كما يقبلها scripts/bundle-path.sh): العقد
  // نفسه، والإصدار الذي تعلنه معلوماتها هو الذي يطبعه منفِّذها؛ وإلا فهي النسخة المثبَّتة نفسها
  const anyVersion = process.env.MEEM_BUNDLE_ANY_VERSION === "1";
  if (!anyVersion) assert.equal(info.version, pin.version);
  assert.equal(info.contract, pin.contract);
  assert.equal(info.bundled, true);
  assert.ok(readFileSync(join(BUNDLE, "NOTICE"), "utf-8").includes("llvmlite"));
  // كل ملف رخصة يسمّيه NOTICE موجود في licenses/، ولا ملف هناك لا يذكره
  const notice = readFileSync(join(BUNDLE, "NOTICE"), "utf-8");
  const named = [...new Set([...notice.matchAll(/licenses\/([^\s؛،)]+)/g)].map((m) => m[1]))].sort();
  const shipped = readdirSync(join(BUNDLE, "licenses")).sort();
  assert.deepEqual(named, shipped, "ملفات الرخص و NOTICE");
  assert.ok(shipped.length >= 9, `fs alrkhs: ${shipped.length}`);
  const version = JSON.parse(spawnSync(MEEM, ["--version", "--json"], { encoding: "utf-8" }).stdout);
  assert.equal(version.version, anyVersion ? info.version : pin.version);
  assert.equal(version.bundled, true);
  const self = spawnSync(MEEM, ["--self-test"], { encoding: "utf-8" });
  assert.equal(self.status, 0, self.stdout + self.stderr);
  assert.match(self.stdout, /the self-check passed/);
});

test("من نظام ملفات للقراءة فقط: فحص وتشغيل واستيراد وحدة ونداء C وإصلاح، والكتابة في المجلد المؤقت وحده", { skip: !BUNDLE || !bwrap }, () => {
  const work = mkdtempSync(join(tmpdir(), "mce-ro-"));
  try {
    // أسماء الأنواع كما يصفها المجمّع (عدد/كسر حتى 0.11، عدد64/كسر64 منذ 0.12)
    const { int, float } = commonTypes(tables());
    writeFileSync(join(work, "module.me"), `func twice(x ${int}) ${int}:\n    return x * 2\n`);
    writeFileSync(join(work, "main.me"), [
      "import module",
      "import math",
      `extern "m" func root_trbyay(x ${float}) ${float} as "sqrt"`,
      'print("وحدة: ", module.twice(21))',
      'print("خارجي: ", root_trbyay(81))',
      "",
    ].join("\n"));
    // الجذر كله للقراءة فقط (ومعه مجلد الحزمة ومجلد المشروع والبيت)؛ /tmp وحده قابل للكتابة وفارغ
    const sandbox = (args: string[]) => spawnSync("bwrap", [
      "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--ro-bind", work, "/tmp/project",
      "--chdir", "/tmp/project", "--setenv", "HOME", "/nonexistent", "--unsetenv", "XDG_CACHE_HOME", MEEM, ...args,
    ], { encoding: "utf-8" });
    const checked = sandbox(["--check", "--json", "main.me"]);
    assert.equal(JSON.parse(checked.stdout).summary.errors, 0, checked.stdout + checked.stderr);
    const ran = sandbox(["main.me"]);
    assert.equal(ran.status, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /وحدة: 42/);
    assert.match(ran.stdout, /خارجي: 9/);
    assert.equal(sandbox(["--self-test"]).status, 0);
    assert.equal(sandbox(["--list-module", "math", "--json"]).status, 0);
    // لم يُكتب شيء بجوار المصادر (لا ملفات مؤقتة ولا مخرجات)
    assert.deepEqual(readdirSync(work).sort(), ["main.me", "module.me"].sort());
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("الحزمة لا تتغير بتشغيلها (لا ملفات تُكتب داخلها)", { skip: !BUNDLE }, () => {
  const count = (dir: string): number => readdirSync(dir, { withFileTypes: true })
    .reduce((n, e) => n + (e.isDirectory() ? count(join(dir, e.name)) : 1), 0);
  const before = count(BUNDLE);
  const work = mkdtempSync(join(tmpdir(), "mce-run-"));
  try {
    writeFileSync(join(work, "x.me"), 'print("تم")\n');
    assert.match(spawnSync(MEEM, ["x.me"], { cwd: work, encoding: "utf-8" }).stdout, /تم/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  assert.equal(count(BUNDLE), before);
  assert.ok(!existsSync(join(BUNDLE, "__pycache__")));
});
