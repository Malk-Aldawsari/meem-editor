// أخطاء الترجمة التي أضافها المجمّع 0.5.2 و 0.6.0، وأخطاء الاستعمال على stderr: تصل المحرر تشخيصاً بموضعه.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { CheckResult, toEditorDiagnostics } from "../src/language/diagnostics";
import { buildProblems, markersFor } from "../src/language/problems";
import { commonTypes } from "../src/language/info";
import { check, compiler, tables } from "./helpers";

/** علامات المحرر لنص: «النص المعلَّم»، سطره، شدته، ورسالته. */
function marks(source: string, result = check(source)) {
  const doc = Text.of(source.split("\n"));
  return toEditorDiagnostics(doc, result.diagnostics).map((m) => ({
    text: doc.sliceString(m.from, m.to), line: doc.lineAt(m.from).number, severity: m.severity, message: m.message,
  }));
}

test("حالات على كسر: خطأ واحد على المتغير بعد «حالات»، ومعه تلميح المجمّع", () => {
  const source = 'k = 1.5\nmatch k:\n    case 1.5:\n        print("نصف")\n    case _:\n        print("غيره")\n';
  const result = check(source);
  assert.equal(result.summary.errors, 1);
  const [mark] = marks(source, result);
  assert.deepEqual({ text: mark.text, line: mark.line, severity: mark.severity }, { text: "k", line: 2, severity: "error" });
  assert.match(mark.message, /f64/);
  assert.match(mark.message, /'match'/);
  assert.ok(result.diagnostics[0].hint && mark.message.includes(result.diagnostics[0].hint.split(";")[0]), mark.message);
  // وعلى عدد صحيح لا خطأ: الخطأ خاص بالكسر
  assert.equal(check(source.replace("1.5\n", "1\n").replace("case 1.5:", "case 1:")).summary.errors, 0);
});

test("حقل بلا قيمة افتراضية بعد حقل له قيمة: الخطأ على اسم الحقل في سطره", () => {
  const { int } = commonTypes(tables());
  const source = `struct point:\n    x ${int} = 0\n    y ${int}\nn = point(1, 2)\nprint(n.x)\n`;
  const result = check(source);
  assert.equal(result.summary.errors, 1);
  const [mark] = marks(source, result);
  assert.deepEqual({ text: mark.text, line: mark.line, severity: mark.severity }, { text: "y", line: 3, severity: "error" });
  assert.match(mark.message, /default value/);
  const [problem] = buildProblems("field.me", result.diagnostics, "/project");
  assert.equal(`${problem.diag.line}:${problem.diag.column}`, "3:5");
  // الترتيب الصحيح مقبول
  assert.equal(check(`struct point:\n    y ${int}\n    x ${int} = 0\nn = point(1)\nprint(n.x)\n`).summary.errors, 0);
});

test("ملف ليس UTF-8: خطأ على سطر الاستيراد في الملف الرئيسي؛ والملف نفسه (منذ 0.6.0) تشخيص لفظي بموضعه", () => {
  const dir = mkdtempSync(join(tmpdir(), "mce-utf8-"));
  try {
    writeFileSync(join(dir, "bad.me"), Buffer.concat([Buffer.from('print("'), Buffer.from([0xff, 0xfe]), Buffer.from('")\n')]));
    const source = 'import "bad.me"\nprint(1)\n';
    const result = check(source, [], join(dir, "main.me"));
    assert.equal(result.summary.errors, 1);
    const problems = buildProblems("main.me", result.diagnostics, dir);
    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, "main.me");
    const doc = Text.of(source.split("\n"));
    const [mark] = toEditorDiagnostics(doc, markersFor("main.me", problems));
    assert.equal(doc.lineAt(mark.from).number, 1);
    assert.equal(doc.sliceString(mark.from, mark.to), "import");
    assert.match(mark.message, /UTF-8/);
    // الملف الرئيسي نفسه ليس UTF-8 (منذ 0.6.0): JSON صالح على stdout برمز 2، تشخيص لفظي بسطر البايت وعموده،
    // والمحرر (الذي لا يفتح الملف) يجعله مشكلة بموضعها في قائمة المشاكل لا فشلاً عاماً
    const direct = compiler(["--check", "--json", "bad.me"], "", dir);
    assert.equal(direct.code, 2);
    const own = JSON.parse(direct.stdout) as CheckResult;
    assert.equal(own.ok, false);
    assert.equal(own.diagnostics.length, 1);
    const [lexical] = own.diagnostics;
    assert.equal(lexical.phase, "lexical");
    assert.match(lexical.message, /is not UTF-8.*0xff/);
    assert.deepEqual([lexical.line, lexical.column], [1, 8]);   // البايت 0xff بعد «print("»: العمود الثامن
    const listed = buildProblems("bad.me", own.diagnostics, dir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].file, "bad.me");
    assert.equal(`${listed[0].file}:${listed[0].diag.line}:${listed[0].diag.column}`, "bad.me:1:8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("أخطاء الاستعمال على stderr وحده برمز 1 (الميزة usage-on-stderr)، و JSON الأدوات على stdout وحده", () => {
  assert.ok(tables().info.features.includes("usage-on-stderr"), "المجمّع لا يعلن usage-on-stderr");
  for (const args of [["--bogus"], ["build"], ["build", "--json"], ["--check"], ["--list-module"]]) {
    const r = compiler(args);
    assert.equal(r.code, 1, `${args}: char ${r.code}`);
    assert.equal(r.stdout, "", `${args}: stdout not fargha`);
    assert.match(r.stderr, /^error/m, `${args}`);
  }
  // خرج الأدوات الذي يحلله المحرر: JSON صالح على stdout، ولا شيء على stderr
  for (const args of [["--version"], ["--list-keywords"], ["--list-types"], ["--list-modules"], ["--list-options"]]) {
    const r = compiler([...args, "--json"]);
    assert.equal(r.code, 0, String(args));
    assert.equal(r.stderr, "", `${args}: ${r.stderr}`);
    assert.ok(JSON.parse(r.stdout), String(args));
  }
  // أخطاء الترجمة مع --json: التشخيصات JSON على stdout (المحرر يقرؤها منه)، ورمز الخروج 0 للفحص
  const checked = compiler(["--check", "--json", "--stdin", "x.me"], "print(unknown)\n");
  assert.equal((JSON.parse(checked.stdout) as CheckResult).summary.errors, 1);
});
