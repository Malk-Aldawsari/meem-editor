// الوحدات والملفات المتعددة على ملفات القبول في المجمّع (tests/programs/متعدد): كل تشخيص يُربط بملفه،
// المواضع المرتبطة (سطر المكتبة، سطر الاستيراد) تُعرض في ملفاتها، وروابط المخرجات تعرف الملف.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { CheckResult, findLocations, toEditorDiagnostics } from "../src/language/diagnostics";
import { Problem, buildProblems, markersFor, mergeProblems, projectName, resolvePath } from "../src/language/problems";
import { HAS_PROGRAMS, PROGRAMS, check, compiler, tables } from "./helpers";
import { commonTypes } from "../src/language/info";

const MULTI = join(PROGRAMS, "متعدد");
const needsPrograms = { skip: !HAS_PROGRAMS };
const EXT = tables().info.file_extension ?? ".م";
/** ملفات القبول: البرامج الرئيسية المرقّمة (ما عداها مكتبات تستوردها). */
const MAINS = !HAS_PROGRAMS ? [] : readdirSync(MULTI).filter((f) => /^\d/.test(f) && f.endsWith(EXT)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
const read = (name: string) => readFileSync(join(MULTI, name), "utf-8");
const doc = (name: string) => Text.of(read(name).split("\n"));

/** مشاكل ملف قبول كما يراها المحرر: محتواه عبر stdin باسمه في مجلده (كما تفعل الخلفية). */
function problemsOf(main: string, source = read(main), dir = MULTI): Problem[] {
  // بعض ملفات القبول لها خيارات (ملف .args بجانبها، مثل --no-ffi) تغيّر نتيجة الفحص
  const argsFile = join(MULTI, main.replace(EXT, ".args"));
  const extra = existsSync(argsFile) ? readFileSync(argsFile, "utf-8").split(/\s+/).filter((a) => a.startsWith("--")) : [];
  return buildProblems(main, check(source, extra, join(dir, main)).diagnostics, dir);
}

test("المسار الكامل من المجمّع ← اسم الملف في المشروع", () => {
  assert.equal(projectName("/مشروع", "/مشروع/رئيسي.م"), "رئيسي.م");
  assert.equal(projectName("/مشروع/", "/مشروع/ادوات/هندسة.م"), "ادوات/هندسة.م");
  assert.equal(projectName("C:\\مشروع", "C:\\مشروع\\ادوات\\هندسة.م"), "ادوات/هندسة.م");
  // وحدة قياسية أو ملف من MEEM_PATH: خارج المشروع
  assert.equal(projectName("/مشروع", "/usr/share/meem/my_compiler/stdlib/رياضيات.م"), null);
  assert.equal(projectName("/مشروع", "/مشروع_آخر/س.م"), null);
  assert.equal(projectName("/مشروع", null), null);
  assert.equal(resolvePath("ا/ب", "./ج/../د.م"), "ا/ب/د.م");
  assert.equal(resolvePath("", "../خارج.م"), null);
});

test(`ملفات القبول (${MAINS.length}): كل تشخيص في ملفه الصحيح وعلى سطره وعموده`, needsPrograms, () => {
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
      if (!p.file && p.diag.path && !p.diag.path.startsWith(MULTI)) continue;      // وحدة قياسية: خارج المشروع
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
        if (r.line > 0) assert.ok(r.line <= doc(r.file!).lines, `سطر الموضع المرتبط خارج الملف: ${where}`);
      }
    }
  }
  console.log(`# ${MAINS.length} ملف قبول، ${total} تشخيصاً كلها في ملفاتها`);
});

test("خطأ داخل مكتبة: يظهر عند موضع الاستدعاء، ومعه سطر المكتبة في ملفها", needsPrograms, () => {
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const problems = problemsOf(main);
  assert.equal(problems.length, 2);
  assert.ok(problems.every((p) => p.file === main && p.related.length === 1));
  assert.deepEqual(problems.map((p) => [p.related[0].kind, p.related[0].file, p.related[0].line]), [["origin", "عامة.م", 3], ["origin", "عامة.م", 3]]);
  // في الملف الرئيسي: العلامتان على موضعي الاستدعاء
  const inMain = toEditorDiagnostics(doc(main), markersFor(main, problems));
  assert.deepEqual(inMain.map((m) => [doc(main).sliceString(m.from, m.to), m.severity]), [["اول_زائد_واحد", "error"], ["عميقة", "error"]]);
  assert.ok(inMain.every((m) => m.message.includes("عامة.م")), "ملاحظة المجمّع بسطر المكتبة تُعرض مع الخطأ");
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

test("خطأ في ملف مستورد: في ملفه، وعند سطر الاستيراد في الملف الرئيسي", needsPrograms, () => {
  const main = MAINS.find((f) => f.startsWith("6_"))!;
  const problems = problemsOf(main);
  assert.deepEqual(problems.map((p) => [p.file, p.diag.line]), [["مكتبه_سيئة.م", 5]]);
  assert.deepEqual(problems[0].related.map((r) => [r.kind, r.file, r.line]), [["imported_from", main, 2]]);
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

test("ملف في مجلد فرعي: أسماؤه نسبية للمشروع، وملفات البرنامج في files", needsPrograms, () => {
  const ok = problemsOf(MAINS.find((f) => f.startsWith("9_"))!);
  assert.deepEqual(ok, []);
  // مكتبة في مجلد فرعي تُفحص وحدها (كما حين تُفتح في المحرر): استيرادها النسبي يُحل من مجلدها
  const nested = check(read("ادوات/هندسة.م"), [], join(MULTI, "ادوات/هندسة.م"));
  assert.deepEqual(buildProblems("ادوات/هندسة.م", nested.diagnostics, MULTI), []);
  // ملفات البرنامج بمساراتها الكاملة: بها يعرف المحرر أن ملفاً مفتوحاً جزء من برنامج ملفٍ رئيسي
  assert.deepEqual(nested.files!.map((f) => [projectName(MULTI, f.path), f.main]), [["ادوات/قياس.م", false], ["ادوات/هندسة.م", true]]);
  const program = check(read(MAINS.find((f) => f.startsWith("9_"))!), [], join(MULTI, MAINS.find((f) => f.startsWith("9_"))!));
  assert.ok(program.files!.some((f) => projectName(MULTI, f.path) === "ادوات/قياس.م"), "الاستيراد غير المباشر في files");
  assert.deepEqual(program.imports!.map((i) => [i.target, i.alias, projectName(MULTI, i.path)]), [
    ["ادوات/هندسة", "هندسة", "ادوات/هندسة.م"], ["ادوات/هندسة.م", "ه", "ادوات/هندسة.م"],
  ]);
  // خطأ في عضو وحدة من مجلد فرعي: في الملف الرئيسي
  const bad = problemsOf("جديد.م", 'استورد "ادوات/هندسة"\nاطبع(هندسة.غير(1))\n');
  assert.deepEqual(bad.map((p) => [p.file, p.diag.line]), [["جديد.م", 2]]);
});

test("استيراد ملف معدّل غير محفوظ: --overlay يجعل الفحص يرى محتوى المحرر، بلا نسخة للمشروع ولا كتابة فيه", needsPrograms, () => {
  const temp = mkdtempSync(join(tmpdir(), "mim-overlay-"));
  try {
    const main = "استورد مكتبه\nاطبع(دالة_لم_تُحفظ(3))\n";
    assert.equal(problemsOf("رئيسي.م", main).length, 1, "بلا تراكب: الدالة غير موجودة في المكتبة على القرص");
    // ما تفعله الخلفية (language.rs): المحتوى غير المحفوظ في ملف مؤقت خارج المشروع، و --overlay مسار=ملف
    const unsaved = join(temp, "0.م");
    const { int } = commonTypes(tables());
    writeFileSync(unsaved, read("مكتبه.م") + `\nداله دالة_لم_تُحفظ(س ${int}) ${int}:\n    ارجع س * 2\n`);
    const overlay = ["--overlay", `${join(MULTI, "مكتبه.م")}=${unsaved}`];
    const seen = check(main, overlay, join(MULTI, "رئيسي.م"));
    assert.deepEqual(seen.diagnostics, [], "مع التراكب: تُرى الدالة غير المحفوظة");
    // وصف الوحدة (للإكمال بعد «مكتبه.»): المجمّع لا يطبّق --overlay على --list-module، فالخلفية تصف النسخة
    // المؤقتة بمسارها حين تكون الوحدة ملفاً مفتوحاً معدّلاً
    const onDisk = JSON.parse(compiler(["--list-module", "مكتبه", "--json", ...overlay], "", MULTI).stdout);
    assert.equal(onDisk.file, join(MULTI, "مكتبه.م"));
    const info = JSON.parse(compiler(["--list-module", unsaved, "--json"], "", MULTI).stdout);
    assert.ok(info.functions.some((f: { name: string }) => f.name === "دالة_لم_تُحفظ"));
    // ملف جديد لم يُحفظ قط (لا وجود له على القرص) يُستورد من محتواه
    const fresh = join(temp, "1.م");
    writeFileSync(fresh, `داله من_ملف_جديد() ${commonTypes(tables()).int}:\n    ارجع 7\n`);
    const created = check("استورد لم_يُحفظ_قط\nاطبع(من_ملف_جديد())\n", ["--overlay", `${join(MULTI, "لم_يُحفظ_قط.م")}=${fresh}`], join(MULTI, "رئيسي.م"));
    assert.deepEqual(created.diagnostics, []);
    assert.equal(read("مكتبه.م").includes("دالة_لم_تُحفظ"), false, "الأصل لم يُمسّ");
    assert.equal(existsSync(join(MULTI, "لم_يُحفظ_قط.م")), false);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test("دمج مشاكل فحصين بلا تكرار", needsPrograms, () => {
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const a = problemsOf(main);
  assert.equal(mergeProblems(a, problemsOf(main)).length, a.length);
  assert.equal(mergeProblems(a, problemsOf(MAINS.find((f) => f.startsWith("6_"))!)).length, a.length + 1);
});

test("روابط الطرفية: الملف والسطر في أخطاء الترجمة والتشغيل لبرنامج متعدد الملفات", needsPrograms, () => {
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

test("الإصلاح على ملف مستورَد يعمل على ذلك الملف، في نسخة لا تمس المشروع", { skip: !HAS_PROGRAMS || !tables().info.features.includes("fix") }, () => {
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
    // الصيغ القديمة (أخطاء منذ 0.8.0، وتحذيرات قبله) زالت؛ ويبقى ما ليس صيغة قديمة، كتحذير الدالة غير المستدعاة
    const before_: CheckResult = check(read("قديمه.م"), [], join(dir, "قديمه.م"));
    const left: CheckResult = check(fixed, [], join(dir, "قديمه.م"));
    const oldForms = (r: CheckResult) => r.summary.errors + r.summary.warnings;
    assert.ok(oldForms(left) < oldForms(before_), `${oldForms(before_)} ← ${oldForms(left)}`);
    assert.equal(left.summary.errors, 0);
    assert.equal(readFileSync(join(dir, "قديمه.م"), "utf-8"), read("قديمه.م"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("المجمّع والعقد: meem --version --json يعطي رقم العقد الذي بُني عليه المحرر", () => {
  const line = compiler(["--version"]).stdout.trim();
  // الإصدار، ومعه في الحزم الحديثة رقم البناء (meem 0.4.0+583fb05)
  assert.match(line, /^meem \d+\.\d+\.\d+(\+[0-9a-f]+)?$/);
  const info = JSON.parse(compiler(["--version", "--json"]).stdout);
  assert.match(info.version, /^\d+\.\d+\.\d+$/, "الإصدار في JSON بلا رقم البناء (المحرر يقارنه بالمثبَّت)");
  // عقد الحزمة المثبَّتة هو ما بُني عليه المحرر (SUPPORTED_CONTRACT في compiler.rs)
  const supported = Number(/pub const SUPPORTED_CONTRACT: u64 = (\d+);/.exec(readFileSync(join(process.cwd(), "src-tauri/src/compiler.rs"), "utf-8"))![1]);
  assert.equal(info.contract, supported, "عقد الأدوات الذي يدعمه المحرر (SUPPORTED_CONTRACT في compiler.rs)");
  // صيغة --check --json: 2 حتى 0.7.x، و3 منذ العقد 2 (حقل id، وحُذف deprecated)
  assert.equal(info.check_json, info.contract >= 2 ? 3 : 2);
  assert.equal(tables().info.contract, info.contract);
  for (const feature of ["check", "stdin", "modules", "list-module"]) assert.ok(tables().info.features.includes(feature), feature);
});

// ------------------------------------------------------------------ العرض المضغوط لقائمة المشاكل
import { groupProblems as groupOf, oneLine as oneLineOf, splitSourceLine as splitOf } from "../src/language/problems";

test("قائمة المشاكل: المتكرر يُجمع صفاً واحداً، والنص يُختصر إلى سطر، والسطر المصدري يُقسم حول الخطأ", () => {
  const make = (message: string, line: number, severity: "error" | "warning" = "error", file = "ا.م") =>
    ({ main: "ا.م", file, label: file, related: [], diag: { severity, phase: "semantic", phase_label: "دلالي", message, line, column: 1, length: 1, hint: null, notes: [] } });
  const groups = groupOf([make("س غير معرف", 1), make("ص غير معرف", 2), make("س غير معرف", 5), make("س غير معرف", 9), make("س غير معرف", 3, "warning"), make("س غير معرف", 4, "error", "ب.م")]);
  assert.deepEqual(groups.map((g) => [g.first.diag.line, g.items.length]), [[1, 3], [2, 1], [3, 1], [4, 1]]);
  assert.deepEqual(groups[0].items.map((p) => p.diag.line), [1, 5, 9]);
  assert.equal(groupOf([]).length, 0);
  assert.equal(oneLineOf("  سطر أول\n   سطر ثانٍ\t\tآخر "), "سطر أول سطر ثانٍ آخر");
  assert.deepEqual(splitOf("اطبع(س + مجهول)", 10, 5), ["اطبع(س + ", "مجهول", ")"]);
  assert.deepEqual(splitOf("اطبع(س)", 40, 3), ["اطبع(س)", "", ""], "عمود بعد نهاية السطر");
  assert.deepEqual(splitOf("😀ab", 2, 1), ["😀", "a", "b"], "العمود بالأحرف لا بوحدات UTF-16");
});
