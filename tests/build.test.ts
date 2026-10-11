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
  assert.equal(defaultOutput("ادوات/قياس.م", ".م"), "ادوات/قياس");
  assert.equal(defaultOutput("بلا_امتداد", ".م"), "بلا_امتداد.out");
  for (const good of ["برنامج", "ادوات/برنامج", "برنامج it's (1)", "ناتج.bin"]) assert.equal(outputProblem(good, "س.م", ".م"), null, good);
  for (const bad of ["", "  ", "../خارج", "/tmp/س", "ا//ب", "ا/./ب", "س.م", "ادوات/آخر.م", "-o", "ا\\ب", "ا:ب", "ادوات/-س"]) {
    assert.notEqual(outputProblem(bad, "س.م", ".م"), null, JSON.stringify(bad));
  }
  assert.equal(relativeOutput("/مشروع/ادوات/برنامج", "/مشروع"), "ادوات/برنامج");
  assert.equal(relativeOutput("/مشروع/ادوات/برنامج", "/مشروع/"), "ادوات/برنامج");
  assert.equal(relativeOutput("/آخر/برنامج", "/مشروع"), "/آخر/برنامج");
  assert.equal(runLine("/مشروع/عربي", "/مشروع"), "'./عربي'");
  assert.equal(runLine("/مشروع/مجلد فراغ/برنامج it's", "/مشروع"), "'./مجلد فراغ/برنامج it'\\''s'");
  assert.equal(runLine("/آخر/برنامج", "/مشروع"), "'/آخر/برنامج'");
  assert.ok(supportsBuild(["check", "build"]) && !supportsBuild(["check", "json"]));
  assert.match(describeBuild({ output: "/س", object: false, static: true, linker: "/l", target: "x86_64-linux-musl", libraries: [] }), /ساكن.*x86_64-linux-musl/);
  assert.match(describeBuild({ output: "/س", object: false, static: false, linker: null, target: null, libraries: ["m"] }), /حركي.*مكتبات C: m/);
});

// على المجمّع نفسه: يُجرى إن كان في هذه الحزمة أمر build (الحزمة المثبَّتة قد تسبقه)
const hasBuild = /meem build/.test(compiler(["--help"]).stdout + compiler(["--help"]).stderr);

test("meem build --json: ناتج يعمل، وأخطاء بصيغة الفحص تدخل قائمة المشاكل", { skip: !hasBuild && "الحزمة المثبَّتة بلا أمر build" }, () => {
  const work = mkdtempSync(join(tmpdir(), "mce-build-"));
  try {
    writeFileSync(join(work, "س.م"), 'اطبع("من ملف تنفيذي")\n');
    writeFileSync(join(work, "خ.م"), "اطبع(غير_معرف)\n");
    const ok = spawnSync(MEEM, ["build", "س.م", "-o", join(work, "ناتج"), "--json"], { cwd: work, encoding: "utf-8" });
    const built = JSON.parse(ok.stdout) as BuildResult;
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.ok(built.ok && built.build && built.build.output === join(work, "ناتج") && existsSync(built.build.output));
    assert.match(spawnSync(built.build.output, [], { encoding: "utf-8" }).stdout, /من ملف تنفيذي/);
    const bad = spawnSync(MEEM, ["build", "خ.م", "--json"], { cwd: work, encoding: "utf-8" });
    const failed = JSON.parse(bad.stdout) as BuildResult;
    assert.equal(bad.status, 2);
    assert.ok(!failed.ok && failed.build === null && !existsSync(join(work, "خ")));
    const problems = buildProblems("خ.م", failed.diagnostics, work);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, "خ.م");
    assert.equal(problems[0].diag.severity, "error");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
