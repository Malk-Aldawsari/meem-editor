// أخطاء الترجمة التي أضافها المجمّع 0.5.2، وأخطاء الاستعمال على stderr: تصل المحرر تشخيصاً بموضعه.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { CheckResult, toEditorDiagnostics } from "../src/language/diagnostics";
import { buildProblems, markersFor } from "../src/language/problems";
import { check, compiler, tables } from "./helpers";

/** علامات المحرر لنص: «النص المعلَّم»، سطره، شدته، ورسالته. */
function marks(source: string, result = check(source)) {
  const doc = Text.of(source.split("\n"));
  return toEditorDiagnostics(doc, result.diagnostics).map((m) => ({
    text: doc.sliceString(m.from, m.to), line: doc.lineAt(m.from).number, severity: m.severity, message: m.message,
  }));
}

test("حالات على كسر: خطأ واحد على المتغير بعد «حالات»، ومعه تلميح المجمّع", () => {
  const source = 'ك = 1.5\nحالات ك:\n    حاله 1.5:\n        اطبع("نصف")\n    حاله _:\n        اطبع("غيره")\n';
  const result = check(source);
  assert.equal(result.summary.errors, 1);
  const [mark] = marks(source, result);
  assert.deepEqual({ text: mark.text, line: mark.line, severity: mark.severity }, { text: "ك", line: 2, severity: "error" });
  assert.match(mark.message, /كسر/);
  assert.match(mark.message, /حالات/);
  assert.ok(result.diagnostics[0].hint && mark.message.includes(result.diagnostics[0].hint.split("؛")[0]), mark.message);
  // وعلى عدد صحيح لا خطأ: الخطأ خاص بالكسر
  assert.equal(check(source.replace("1.5\n", "1\n").replace("حاله 1.5:", "حاله 1:")).summary.errors, 0);
});

test("حقل بلا قيمة افتراضية بعد حقل له قيمة: الخطأ على اسم الحقل في سطره", () => {
  const source = "هيكل نقطة:\n    س عدد = 0\n    ص عدد\nن = نقطة(1, 2)\nاطبع(ن.س)\n";
  const result = check(source);
  assert.equal(result.summary.errors, 1);
  const [mark] = marks(source, result);
  assert.deepEqual({ text: mark.text, line: mark.line, severity: mark.severity }, { text: "ص", line: 3, severity: "error" });
  assert.match(mark.message, /قيمة افتراضية/);
  const [problem] = buildProblems("حقل.م", result.diagnostics, "/مشروع");
  assert.equal(`${problem.diag.line}:${problem.diag.column}`, "3:5");
  // الترتيب الصحيح مقبول
  assert.equal(check("هيكل نقطة:\n    ص عدد\n    س عدد = 0\nن = نقطة(1)\nاطبع(ن.س)\n").summary.errors, 0);
});

test("استيراد ملف ليس UTF-8: خطأ على سطر الاستيراد في الملف الرئيسي؛ والملف نفسه رسالة نصية على stderr", () => {
  const dir = mkdtempSync(join(tmpdir(), "mce-utf8-"));
  try {
    writeFileSync(join(dir, "سيء.م"), Buffer.concat([Buffer.from('اطبع("'), Buffer.from([0xff, 0xfe]), Buffer.from('")\n')]));
    const source = 'استورد "سيء.م"\nاطبع(1)\n';
    const result = check(source, [], join(dir, "رئيسي.م"));
    assert.equal(result.summary.errors, 1);
    const problems = buildProblems("رئيسي.م", result.diagnostics, dir);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, "رئيسي.م");
    const doc = Text.of(source.split("\n"));
    const [mark] = toEditorDiagnostics(doc, markersFor("رئيسي.م", problems));
    assert.equal(doc.lineAt(mark.from).number, 1);
    assert.equal(doc.sliceString(mark.from, mark.to), "استورد");
    assert.match(mark.message, /UTF-8/);
    // الملف الرئيسي نفسه ليس UTF-8: لا JSON على stdout، والرسالة على stderr برمز 2 (المحرر لا يفتح ملفاً كهذا أصلاً)
    const direct = compiler(["--check", "--json", "سيء.م"], "", dir);
    assert.equal(direct.code, 2);
    assert.equal(direct.stdout.trim(), "");
    assert.match(direct.stderr, /ليس بترميز UTF-8/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("أخطاء الاستعمال على stderr وحده برمز 1 (الميزة usage-on-stderr)، و JSON الأدوات على stdout وحده", () => {
  assert.ok(tables().info.features.includes("usage-on-stderr"), "المجمّع لا يعلن usage-on-stderr");
  for (const args of [["--bogus"], ["build"], ["build", "--json"], ["--check"], ["--list-module"]]) {
    const r = compiler(args);
    assert.equal(r.code, 1, `${args}: رمز ${r.code}`);
    assert.equal(r.stdout, "", `${args}: stdout ليس فارغاً`);
    assert.match(r.stderr, /خطأ/, `${args}`);
  }
  // خرج الأدوات الذي يحلله المحرر: JSON صالح على stdout، ولا شيء على stderr
  for (const args of [["--version"], ["--list-keywords"], ["--list-types"], ["--list-modules"], ["--list-options"]]) {
    const r = compiler([...args, "--json"]);
    assert.equal(r.code, 0, String(args));
    assert.equal(r.stderr, "", `${args}: ${r.stderr}`);
    assert.ok(JSON.parse(r.stdout), String(args));
  }
  // أخطاء الترجمة مع --json: التشخيصات JSON على stdout (المحرر يقرؤها منه)، ورمز الخروج 0 للفحص
  const checked = compiler(["--check", "--json", "--stdin", "س.م"], "اطبع(مجهول)\n");
  assert.equal((JSON.parse(checked.stdout) as CheckResult).summary.errors, 1);
});
