// الوحدات والملفات المتعددة على ملفات القبول في المجمّع (tests/programs/متعدد): كل تشخيص يُربط بملفه،
// المواضع المرتبطة (سطر المكتبة، سطر الاستيراد) تُعرض في ملفاتها، وروابط المخرجات تعرف الملف.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { CheckResult, findLocations, toEditorDiagnostics } from "../src/language/diagnostics";
import { Problem, buildProblems, markersFor, mergeProblems, noteLocations, resolveFile, resolvePath } from "../src/language/problems";
import { COMPILER_ROOT, check, compiler, tables } from "./helpers";

const MULTI = join(COMPILER_ROOT, "my_compiler", "tests", "programs", "متعدد");
const EXT = tables().info.file_extension ?? ".م";
/** ملفات القبول: البرامج الرئيسية المرقّمة (ما عداها مكتبات تستوردها). */
const MAINS = readdirSync(MULTI).filter((f) => /^\d/.test(f) && f.endsWith(EXT)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const read = (name: string) => readFileSync(join(MULTI, name), "utf-8");
const doc = (name: string) => Text.of(read(name).split("\n"));

/** مشاكل ملف قبول كما يراها المحرر: محتواه عبر stdin باسمه في مجلده (كما تفعل الخلفية). */
function problemsOf(main: string, source = read(main), dir = MULTI): Problem[] {
  // بعض ملفات القبول لها خيارات (ملف .args بجانبها، مثل --no-ffi) تغيّر نتيجة الفحص
  const argsFile = join(MULTI, main.replace(EXT, ".args"));
  const extra = existsSync(argsFile) ? readFileSync(argsFile, "utf-8").split(/\s+/).filter((a) => a.startsWith("--")) : [];
  return buildProblems(main, check(source, extra, join(dir, main)).diagnostics, EXT);
}

test("تحويل أسماء ملفات المجمّع إلى أسماء المشروع", () => {
  assert.equal(resolveFile("رئيسي.م", "رئيسي.م"), "رئيسي.م");
  assert.equal(resolveFile("رئيسي.م", undefined), "رئيسي.م");
  assert.equal(resolveFile("رئيسي.م", "ادوات/هندسة.م"), "ادوات/هندسة.م");
  assert.equal(resolveFile("ادوات/هندسة.م", "هندسة.م"), "ادوات/هندسة.م");
  assert.equal(resolveFile("ادوات/هندسة.م", "قياس.م"), "ادوات/قياس.م");
  assert.equal(resolveFile("ادوات/هندسة.م", "../مكتبه.م"), "مكتبه.م");
  assert.equal(resolveFile("رئيسي.م", "../خارج.م"), null);
  assert.equal(resolveFile("رئيسي.م", "/usr/lib/meem/رياضيات.م"), null);
  assert.equal(resolvePath("ا/ب", "./ج/../د.م"), "ا/ب/د.م");
  assert.deepEqual(noteLocations("في عامة.م، سطر 3: ارجع ق[0] + 1", EXT), [{ label: "عامة.م", line: 3 }]);
  assert.deepEqual(noteLocations("استُورد من 6_مكتبه_سيئة.م، سطر 2", EXT), [{ label: "6_مكتبه_سيئة.م", line: 2 }]);
  assert.deepEqual(noteLocations("بُحث عنها في: المكتبة القياسية، س.م، مكتبات/س.م", EXT), []);
});

test(`ملفات القبول (${MAINS.length}): كل تشخيص في ملفه الصحيح وعلى سطره وعموده`, () => {
  assert.ok(MAINS.length >= 11, `ملفات القبول في متعدد/: ${MAINS.length}`);
  let total = 0;
  for (const main of MAINS) {
    const problems = problemsOf(main);
    // عدد الأخطاء يطابق ما يطبعه المجمّع نصاً عند التشغيل (الملف المرجعي .out)
    const expected = existsSync(join(MULTI, main.replace(EXT, ".out"))) ? read(main.replace(EXT, ".out")) : null;
    if (expected && /--- exit: 2 ---/.test(expected)) {
      const printed = [...expected.matchAll(/^\[خطأ [^\]]+\]/gm)].length;
      assert.equal(problems.filter((p) => p.diag.severity === "error").length, printed, `${main}: عدد الأخطاء`);
    }
    for (const p of problems) {
      total++;
      const where = `${main} ← ${p.label}:${p.diag.line}:${p.diag.column} ${p.diag.message}`;
      assert.ok(p.file && existsSync(join(MULTI, p.file)), `ملف التشخيص غير موجود: ${where}`);
      const text = doc(p.file!);
      if (p.diag.line < 1) continue;                    // تشخيص على الملف كله (ملف غير موجود...)
      assert.ok(p.diag.line <= text.lines, `سطر خارج الملف: ${where}`);
      const line = text.line(p.diag.line);
      assert.equal(p.diag.source_line, line.text, `نص السطر يخالف الملف: ${where}`);
      // العلامة في هذا الملف تقع على النص الذي يقصده المجمّع
      const own = markersFor(p.file!, [p]).filter((m) => !m.wholeLine);
      const [mark] = toEditorDiagnostics(text, own);
      const wanted = [...line.text].slice(p.diag.column - 1, p.diag.column - 1 + Math.max(1, p.diag.length)).join("");
      assert.equal(text.sliceString(mark.from, mark.to), wanted, where);
      for (const r of p.related) {
        assert.ok(r.file && existsSync(join(MULTI, r.file)), `ملف الموضع المرتبط غير موجود: ${where} ← ${r.label}`);
        assert.ok(r.line >= 1 && r.line <= doc(r.file!).lines, `سطر الموضع المرتبط خارج الملف: ${where}`);
      }
    }
  }
  console.log(`# ${MAINS.length} ملف قبول، ${total} تشخيصاً كلها في ملفاتها`);
});

test("خطأ داخل مكتبة: يظهر عند موضع الاستدعاء، ومعه سطر المكتبة في ملفها", () => {
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const problems = problemsOf(main);
  assert.equal(problems.length, 2);
  assert.ok(problems.every((p) => p.file === main && p.related.length === 1 && p.related[0].file === "عامة.م"));
  // في الملف الرئيسي: العلامتان على موضعي الاستدعاء
  const inMain = toEditorDiagnostics(doc(main), markersFor(main, problems));
  assert.deepEqual(inMain.map((m) => [doc(main).sliceString(m.from, m.to), m.severity]), [["اول_زائد_واحد", "error"], ["عميقة", "error"]]);
  assert.ok(inMain.every((m) => m.message.includes("ملاحظة: في عامة.م، سطر 3")));
  // في المكتبة: ملاحظة على السطر الذي سبّب الخطأ، تذكر موضع الاستدعاء
  const lib = doc("عامة.م");
  const inLib = toEditorDiagnostics(lib, markersFor("عامة.م", problems));
  assert.equal(inLib.length, 2);
  for (const m of inLib) {
    assert.equal(m.severity, "info");
    assert.equal(lib.lineAt(m.from).number, 3);
    assert.equal(lib.sliceString(m.from, m.to), lib.line(3).text.trim());
    assert.match(m.message, new RegExp(`في ${main}:[45]`));
  }
});

test("خطأ في ملف مستورد: في ملفه، وعند سطر الاستيراد في الملف الرئيسي", () => {
  const main = MAINS.find((f) => f.startsWith("6_"))!;
  const problems = problemsOf(main);
  assert.deepEqual(problems.map((p) => [p.file, p.diag.line]), [["مكتبه_سيئة.م", 5]]);
  const lib = doc("مكتبه_سيئة.م");
  const [inLib] = toEditorDiagnostics(lib, markersFor("مكتبه_سيئة.م", problems));
  assert.equal(inLib.severity, "error");
  assert.equal(lib.lineAt(inLib.from).number, 5);
  // الملف الرئيسي: الخطأ نفسه بشدته على سطر الاستيراد كاملاً
  const text = doc(main);
  const inMain = toEditorDiagnostics(text, markersFor(main, problems));
  assert.equal(inMain.length, 1);
  assert.equal(inMain[0].severity, "error");
  assert.equal(text.sliceString(inMain[0].from, inMain[0].to), "استورد مكتبه_سيئة");
  assert.match(inMain[0].message, /مكتبه_سيئة\.م:5/);
  // خطأ نحوي في مكتبة (بلا ملاحظة استيراد): في ملفه فقط
  const syntax = problemsOf(MAINS.find((f) => f.startsWith("19_"))!);
  assert.deepEqual(syntax.map((p) => [p.file, p.diag.phase]), [["نحوي_سيئ.م", "syntax"]]);
});

test("ملف في مجلد فرعي: أسماء ملفاته نسبية لمجلده", () => {
  const ok = problemsOf(MAINS.find((f) => f.startsWith("9_"))!);
  assert.deepEqual(ok, []);
  // مكتبة في مجلد فرعي تُفحص وحدها (كما حين تُفتح في المحرر): استيرادها النسبي يُحل من مجلدها
  assert.deepEqual(buildProblems("ادوات/هندسة.م", check(read("ادوات/هندسة.م"), [], join(MULTI, "ادوات/هندسة.م")).diagnostics, EXT), []);
  // خطأ في عضو وحدة من مجلد فرعي: في الملف الرئيسي
  const bad = problemsOf("جديد.م", 'استورد "ادوات/هندسة"\nاطبع(هندسة.غير(1))\n');
  assert.deepEqual(bad.map((p) => [p.file, p.diag.line]), [["جديد.م", 2]]);
});

test("استيراد ملف معدّل غير محفوظ: الفحص يرى محتوى المحرر حين يُحل الاستيراد من نسخة فيها المحتوى الحالي", () => {
  // ما تفعله الخلفية (overlay.rs): نسخة من المشروع فيها محتوى المحرر غير المحفوظ، والفحص عبر stdin بمسار فيها
  const dir = mkdtempSync(join(tmpdir(), "mim-overlay-"));
  try {
    cpSync(MULTI, dir, { recursive: true });
    const main = "استورد مكتبه\nاطبع(دالة_لم_تُحفظ(3))\n";
    assert.equal(problemsOf("رئيسي.م", main, dir).length, 1, "قبل التعديل: الدالة غير موجودة في المكتبة");
    writeFileSync(join(dir, "مكتبه.م"), read("مكتبه.م") + "\nداله دالة_لم_تُحفظ(س عدد) عدد:\n    ارجع س * 2\n");
    assert.deepEqual(problemsOf("رئيسي.م", main, dir), [], "بعد التعديل غير المحفوظ: تُرى الدالة");
    assert.equal(read("مكتبه.م").includes("دالة_لم_تُحفظ"), false, "الأصل لم يُمسّ");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("دمج مشاكل فحصين بلا تكرار", () => {
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const a = problemsOf(main);
  assert.equal(mergeProblems(a, problemsOf(main)).length, a.length);
  assert.equal(mergeProblems(a, problemsOf(MAINS.find((f) => f.startsWith("6_"))!)).length, a.length + 1);
});

test("روابط المخرجات: الملف والسطر في أخطاء الترجمة والتشغيل لبرنامج متعدد الملفات", () => {
  const links = (text: string, loose = true) => findLocations(text, EXT, loose).map((l) => [l.file, l.line, l.column, text.slice(l.index, l.index + l.length)]);
  // خطأ تشغيل داخل مكتبة: الرسالة تذكر ملف المكتبة وسطرها
  const crash = compiler([MAINS.find((f) => f.startsWith("15_"))!], "", MULTI);
  assert.equal(crash.code, 3);
  // (المجمّع قد يضيف بعده موضع الاستدعاء في الملف الرئيسي)
  assert.deepEqual(links(crash.stderr)[0], ["عامة.م", 5, 12, "عامة.م:5:12"]);
  assert.ok(links(crash.stderr).every((l) => l[0] === "عامة.م" || String(l[0]).startsWith("15_")));
  // خطأ ترجمة: موضع الاستدعاء في الرئيسي، وملاحظة بسطر المكتبة
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const failed = compiler([main], "", MULTI);
  const found = links(failed.stdout + failed.stderr);
  assert.deepEqual(found.map((l) => l.slice(0, 3)), [[main, 4, 6], ["عامة.م", 3, 1], [main, 5, 11], ["عامة.م", 3, 1]]);
  assert.equal(found[1][3], "عامة.م، سطر 3");
  // برنامج من ملف واحد: الصيغة القديمة بلا اسم ملف
  assert.deepEqual(links("[خطأ تشغيل] سطر 12:7 - فك مؤشر قيمته لاشيء"), [[null, 12, 7, "سطر 12:7"]]);
  assert.deepEqual(links("  سطر 6: مؤشر[عدد] × 1"), [[null, 6, 1, "سطر 6"]]);
  // مخرجات البرنامج نفسه (غير رسائل المجمّع): «سطر N» بلا عمود ليس رابطاً
  assert.deepEqual(links("سطر 1\nانتهى", false), []);
  assert.deepEqual(links("راجع ادوات/هندسة.م:8:5 ثم مكتبه.م، سطر 2", false).map((l) => l.slice(0, 3)), [["ادوات/هندسة.م", 8, 5], ["مكتبه.م", 2, 1]]);
});

test("الإصلاح على ملف مستورَد يعمل على ذلك الملف، في نسخة لا تمس المشروع", { skip: !tables().info.features.includes("fix") }, () => {
  const dir = mkdtempSync(join(tmpdir(), "mim-fixlib-"));
  try {
    cpSync(MULTI, dir, { recursive: true });
    const before = new Set(readdirSync(dir));
    const result = compiler(["--fix", "قديمه.م"], "", dir);
    const produced = readdirSync(dir).filter((f) => !before.has(f));
    assert.equal(result.code, 0, result.stdout);
    assert.equal(produced.length, 1, `ملف واحد ناتج بجانب المكتبة: ${produced}`);
    const fixed = readFileSync(join(dir, produced[0]), "utf-8");
    assert.notEqual(fixed, read("قديمه.م"));
    // تحذيرات الصيغة القديمة زالت (يبقى ما ليس صيغة قديمة، كتحذير الدالة غير المستدعاة)
    const before_: CheckResult = check(read("قديمه.م"), [], join(dir, "قديمه.م"));
    const left: CheckResult = check(fixed, [], join(dir, "قديمه.م"));
    assert.ok(left.summary.warnings < before_.summary.warnings, `${before_.summary.warnings} ← ${left.summary.warnings}`);
    assert.equal(left.summary.errors, 0);
    assert.equal(readFileSync(join(dir, "قديمه.م"), "utf-8"), read("قديمه.م"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
