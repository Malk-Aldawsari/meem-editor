import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BuildResult, defaultOutput, describeBuild, outputProblem, relativeOutput, runLine, supportsBuild } from "../src/language/build";
import { buildProblems } from "../src/language/problems";
import { MEEM, compiler } from "./helpers";

test("البناء: الاسم الافتراضي، التحقق من اسم الناتج، وسطر التشغيل", () => {
  assert.equal(defaultOutput("tools/measure.me", ".me"), "tools/measure");
  assert.equal(defaultOutput("no_ext", ".me"), "no_ext.out");
  for (const good of ["program", "tools/program", "program it's (1)", "result.bin"]) assert.equal(outputProblem(good, "x.me", ".me"), null, good);
  for (const bad of ["", "  ", "../outside", "/tmp/x", "a//ب", "a/./b", "x.me", "tools/aakhr.me", "-o", "a\\b", "a:b", "tools/-x"]) {
    assert.notEqual(outputProblem(bad, "x.me", ".me"), null, JSON.stringify(bad));
  }
  assert.equal(relativeOutput("/project/tools/program", "/project"), "tools/program");
  assert.equal(relativeOutput("/project/tools/program", "/project/"), "tools/program");
  assert.equal(relativeOutput("/other/program", "/project"), "/other/program");
  assert.equal(runLine("/project/عربي", "/project"), "'./عربي'");
  assert.equal(runLine("/project/مجلد فراغ/برنامج it's", "/project"), "'./مجلد فراغ/برنامج it'\\''s'");
  assert.equal(runLine("/other/program", "/project"), "/other/program");
  assert.ok(supportsBuild(["check", "build"]) && !supportsBuild(["check", "json"]));
  assert.match(describeBuild({ output: "/x", object: false, static: true, linker: "/l", target: "x86_64-linux-musl", libraries: [] }), /static.*x86_64-linux-musl/);
  assert.match(describeBuild({ output: "/x", object: false, static: false, linker: null, target: null, libraries: ["m"] }), /dynamic.*C libraries: m/);
});

// على المجمّع نفسه: يُجرى إن كان في هذه الحزمة أمر build (الحزمة المثبَّتة قد تسبقه)
const hasBuild = /meem build/.test(compiler(["--help"]).stdout + compiler(["--help"]).stderr);

test("meem build --json: ناتج يعمل، وأخطاء بصيغة الفحص تدخل قائمة المشاكل", { skip: !hasBuild && "الحزمة المثبَّتة بلا أمر build" }, () => {
  const work = mkdtempSync(join(tmpdir(), "mce-build-"));
  try {
    writeFileSync(join(work, "x.me"), 'print("من ملف تنفيذي")\n');
    writeFileSync(join(work, "e.me"), "print(not_defined)\n");
    const ok = spawnSync(MEEM, ["build", "x.me", "-o", join(work, "result"), "--json"], { cwd: work, encoding: "utf-8" });
    const built = JSON.parse(ok.stdout) as BuildResult;
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.ok(built.ok && built.build && built.build.output === join(work, "result") && existsSync(built.build.output));
    assert.match(spawnSync(built.build.output, [], { encoding: "utf-8" }).stdout, /من ملف تنفيذي/);
    const bad = spawnSync(MEEM, ["build", "e.me", "--json"], { cwd: work, encoding: "utf-8" });
    const failed = JSON.parse(bad.stdout) as BuildResult;
    assert.equal(bad.status, 2);
    assert.ok(!failed.ok && failed.build === null && !existsSync(join(work, "e")));
    const problems = buildProblems("e.me", failed.diagnostics, work);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, "e.me");
    assert.equal(problems[0].diag.severity, "error");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
