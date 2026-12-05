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

const MULTI = join(PROGRAMS, "multi");
const needsPrograms = { skip: !HAS_PROGRAMS };
const EXT = tables().info.file_extension ?? ".me";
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
  assert.equal(projectName("/project", "/project/main.me"), "main.me");
  assert.equal(projectName("/project/", "/project/tools/geometry.me"), "tools/geometry.me");
  assert.equal(projectName("C:\\project", "C:\\project\\tools\\geometry.me"), "tools/geometry.me");
  // وحدة قياسية أو ملف من MEEM_PATH: خارج المشروع
  assert.equal(projectName("/project", "/usr/share/meem/my_compiler/stdlib/math.me"), null);
  assert.equal(projectName("/project", "/project_aakhr/x.me"), null);
  assert.equal(projectName("/project", null), null);
  assert.equal(resolvePath("a/b", "./c/../d.me"), "a/b/d.me");
  assert.equal(resolvePath("", "../outside.me"), null);
});

test(`ملفات القبول (${MAINS.length}): كل تشخيص في ملفه الصحيح وعلى سطره وعموده`, needsPrograms, () => {
  assert.ok(MAINS.length >= 11, `fs alqbwl in multi/: ${MAINS.length}`);
  let total = 0;
  for (const main of MAINS) {
    const problems = problemsOf(main);
    // عدد الأخطاء يطابق ما يطبعه المجمّع نصاً عند التشغيل (الملف المرجعي .out)
    const expected = existsSync(join(MULTI, main.replace(EXT, ".out"))) ? read(main.replace(EXT, ".out")) : null;
    if (expected && /--- exit: 2 ---/.test(expected)) {
      const printed = [...expected.matchAll(/^\[\w+ error[^\]]*\]/gm)].length;
      assert.equal(problems.filter((p) => p.diag.severity === "error").length, printed, `${main}: count alakhtaa`);
    }
    for (const p of problems) {
      total++;
      const where = `${main} ← ${p.label}:${p.diag.line}:${p.diag.column} ${p.diag.message}`;
      if (!p.file && p.diag.path && !p.diag.path.startsWith(MULTI)) continue;      // وحدة قياسية: خارج المشروع
      assert.ok(p.file && existsSync(join(MULTI, p.file)), `file altshkhys not AlreadyExists: ${where}`);
      const text = doc(p.file!);
      if (p.diag.line < 1) continue;                    // تشخيص على الملف كله (ملف غير موجود...)
      assert.ok(p.diag.line <= text.lines, `line outside file2: ${where}`);
      const line = text.line(p.diag.line);
      assert.equal(p.diag.source_line, line.text, `str line2 ykhalf file2: ${where}`);
      // العلامة في هذا الملف تقع على النص الذي يقصده المجمّع
      const own = markersFor(p.file!, [p]).filter((m) => !m.wholeLine);
      const [mark] = toEditorDiagnostics(text, own);
      const wanted = [...line.text].slice(p.diag.column - 1, p.diag.column - 1 + Math.max(1, p.diag.length)).join("");
      assert.equal(text.sliceString(mark.from, mark.to), wanted, where);
      for (const r of p.related) {
        assert.ok(r.file && existsSync(join(MULTI, r.file)), `file position almrtbt not AlreadyExists: ${where} ← ${r.label}`);
        if (r.line > 0) assert.ok(r.line <= doc(r.file!).lines, `line position almrtbt outside file2: ${where}`);
      }
    }
  }
  console.log(`// ${MAINS.length} ملف قبول، ${total} تشخيصاً كلها في ملفاتها`);
});

test("خطأ داخل مكتبة: يظهر عند موضع الاستدعاء، ومعه سطر المكتبة في ملفها", needsPrograms, () => {
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const problems = problemsOf(main);
  assert.equal(problems.length, 2);
  assert.ok(problems.every((p) => p.file === main && p.related.length === 1));
  assert.deepEqual(problems.map((p) => [p.related[0].kind, p.related[0].file, p.related[0].line]), [["origin", "generic.me", 3], ["origin", "generic.me", 3]]);
  // في الملف الرئيسي: العلامتان على موضعي الاستدعاء
  const inMain = toEditorDiagnostics(doc(main), markersFor(main, problems));
  assert.deepEqual(inMain.map((m) => [doc(main).sliceString(m.from, m.to), m.severity]), [["first_zayd_wahd", "error"], ["deep", "error"]]);
  assert.ok(inMain.every((m) => m.message.includes("generic.me")), "ملاحظة المجمّع بسطر المكتبة تُعرض مع الخطأ");
  // في المكتبة: ملاحظة على السطر الذي سبّب الخطأ، تذكر موضع الاستدعاء
  const lib = doc("generic.me");
  const inLib = toEditorDiagnostics(lib, markersFor("generic.me", problems));
  assert.equal(inLib.length, 2);
  for (const m of inLib) {
    assert.equal(m.severity, "info");
    assert.equal(lib.lineAt(m.from).number, 3);
    assert.equal(lib.sliceString(m.from, m.to), lib.line(3).text.trim());
    assert.match(m.message, new RegExp(`in ${main}:[45]`));
  }
});

test("خطأ في ملف مستورد: في ملفه، وعند سطر الاستيراد في الملف الرئيسي", needsPrograms, () => {
  const main = MAINS.find((f) => f.startsWith("6_"))!;
  const problems = problemsOf(main);
  assert.deepEqual(problems.map((p) => [p.file, p.diag.line]), [["library_bad.me", 5]]);
  assert.deepEqual(problems[0].related.map((r) => [r.kind, r.file, r.line]), [["imported_from", main, 2]]);
  const lib = doc("library_bad.me");
  const [inLib] = toEditorDiagnostics(lib, markersFor("library_bad.me", problems));
  assert.equal(inLib.severity, "error");
  assert.equal(lib.lineAt(inLib.from).number, 5);
  // الملف الرئيسي: الخطأ نفسه بشدته على سطر الاستيراد كاملاً
  const text = doc(main);
  const inMain = toEditorDiagnostics(text, markersFor(main, problems));
  assert.equal(inMain.length, 1);
  assert.equal(inMain[0].severity, "error");
  assert.equal(text.sliceString(inMain[0].from, inMain[0].to), "import library_bad");
  assert.match(inMain[0].message, /library_bad\.me:5/);
  // خطأ نحوي في مكتبة (بلا ملاحظة استيراد): في ملفه فقط
  const syntax = problemsOf(MAINS.find((f) => f.startsWith("19_"))!);
  assert.deepEqual(syntax.map((p) => [p.file, p.diag.phase]), [["syntax_bad.me", "syntax"]]);
});

test("ملف في مجلد فرعي: أسماؤه نسبية للمشروع، وملفات البرنامج في files", needsPrograms, () => {
  // البرنامج المرجعي في ميم 0.18.1 بقي فيه «import "tools/geometry.meem"» (امتداد 0.18.0) فيفشل؛ يُفحص هنا بالامتداد
  // الصحيح، فالمقصود مسارات المجلد الفرعي في المحرر لا بيانات اختبار المجمّع
  const main9 = MAINS.find((f) => f.startsWith("9_"))!;
  const source9 = read(main9).replace('"tools/geometry.meem"', '"tools/geometry.me"');
  const ok = problemsOf(main9, source9);
  assert.deepEqual(ok, []);
  // مكتبة في مجلد فرعي تُفحص وحدها (كما حين تُفتح في المحرر): استيرادها النسبي يُحل من مجلدها
  const nested = check(read("tools/geometry.me"), [], join(MULTI, "tools/geometry.me"));
  assert.deepEqual(buildProblems("tools/geometry.me", nested.diagnostics, MULTI), []);
  // ملفات البرنامج بمساراتها الكاملة: بها يعرف المحرر أن ملفاً مفتوحاً جزء من برنامج ملفٍ رئيسي
  assert.deepEqual(nested.files!.map((f) => [projectName(MULTI, f.path), f.main]), [["tools/measure.me", false], ["tools/geometry.me", true]]);
  const program = check(source9, [], join(MULTI, main9));
  assert.ok(program.files!.some((f) => projectName(MULTI, f.path) === "tools/measure.me"), "الاستيراد غير المباشر في files");
  assert.deepEqual(program.imports!.map((i) => [i.target, i.alias, projectName(MULTI, i.path)]), [
    ["tools/geometry", "geometry", "tools/geometry.me"], ["tools/geometry.me", "h", "tools/geometry.me"],
  ]);
  // خطأ في عضو وحدة من مجلد فرعي: في الملف الرئيسي
  const bad = problemsOf("new.me", 'import "tools/geometry"\nprint(geometry.not(1))\n');
  assert.deepEqual(bad.map((p) => [p.file, p.diag.line]), [["new.me", 2]]);
});

test("استيراد ملف معدّل غير محفوظ: --overlay يجعل الفحص يرى محتوى المحرر، بلا نسخة للمشروع ولا كتابة فيه", needsPrograms, () => {
  const temp = mkdtempSync(join(tmpdir(), "mim-overlay-"));
  try {
    const main = "import library\nprint(fn_not_thfz(3))\n";
    assert.equal(problemsOf("main.me", main).length, 1, "بلا تراكب: الدالة ليست في المكتبة على القرص");
    // ما تفعله الخلفية (language.rs): المحتوى غير المحفوظ في ملف مؤقت خارج المشروع، و --overlay مسار=ملف
    const unsaved = join(temp, "0.me");
    const { int } = commonTypes(tables());
    writeFileSync(unsaved, read("library.me") + `\nfunc fn_not_thfz(x ${int}) ${int}:\n    return x * 2\n`);
    const overlay = ["--overlay", `${join(MULTI, "library.me")}=${unsaved}`];
    const seen = check(main, overlay, join(MULTI, "main.me"));
    assert.deepEqual(seen.diagnostics, [], "مع التراكب: تُرى الدالة غير المحفوظة");
    // وصف الوحدة (للإكمال بعد «مكتبه.»): المجمّع لا يطبّق --overlay على --list-module، فالخلفية تصف النسخة
    // المؤقتة بمسارها حين تكون الوحدة ملفاً مفتوحاً معدّلاً
    const onDisk = JSON.parse(compiler(["--list-module", "library", "--json", ...overlay], "", MULTI).stdout);
    assert.equal(onDisk.file, join(MULTI, "library.me"));
    const info = JSON.parse(compiler(["--list-module", unsaved, "--json"], "", MULTI).stdout);
    assert.ok(info.functions.some((f: { name: string }) => f.name === "fn_not_thfz"));
    // ملف جديد لم يُحفظ قط (لا وجود له على القرص) يُستورد من محتواه
    const fresh = join(temp, "1.me");
    writeFileSync(fresh, `func from_file_jdyd() ${commonTypes(tables()).int}:\n    return 7\n`);
    const created = check("import not_yhfz_qt\nprint(from_file_jdyd())\n", ["--overlay", `${join(MULTI, "not_yhfz_qt.me")}=${fresh}`], join(MULTI, "main.me"));
    assert.deepEqual(created.diagnostics, []);
    assert.equal(read("library.me").includes("fn_not_thfz"), false, "الأصل لم يُمسّ");
    assert.equal(existsSync(join(MULTI, "not_yhfz_qt.me")), false);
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
  assert.deepEqual(links(crash.stderr)[0], ["generic.me", 5, 14, "generic.me:5:14"]);
  assert.ok(links(crash.stderr).every((l) => l[0] === "generic.me" || String(l[0]).startsWith("15_")));
  // خطأ ترجمة: موضع الاستدعاء في الرئيسي، وملاحظة بسطر المكتبة
  const main = MAINS.find((f) => f.startsWith("14_"))!;
  const failed = compiler([main], "", MULTI);
  const found = links(failed.stdout + failed.stderr);
  assert.deepEqual(found.map((l) => l.slice(0, 3)), [[main, 4, 7], ["generic.me", 3, 1], [main, 5, 15], ["generic.me", 3, 1]]);
  assert.equal(found[1][3], "generic.me, line 3");
  // برنامج من ملف واحد: الصيغة القديمة بلا اسم ملف
  assert.deepEqual(links("[runtime error] line 12:7 - dereferencing a pointer whose value is nil"), [[null, 12, 7, "line 12:7"]]);
  assert.deepEqual(links("  line 6: pointer[i64] × 1"), [[null, 6, 1, "line 6"]]);
  // مخرجات البرنامج نفسه (غير رسائل المجمّع): «سطر N» بلا عمود ليس رابطاً
  assert.deepEqual(links("line 1\nended", false), []);
  assert.deepEqual(links("see tools/geometry.me:8:5 then library.me, line 2", false).map((l) => l.slice(0, 3)), [["tools/geometry.me", 8, 5], ["library.me", 2, 1]]);
});

test("الإصلاح على ملف مستورَد يعمل على ذلك الملف، في نسخة لا تمس المشروع", { skip: !HAS_PROGRAMS || !tables().info.features.includes("fix") }, () => {
  const dir = mkdtempSync(join(tmpdir(), "mim-fixlib-"));
  try {
    cpSync(MULTI, dir, { recursive: true });
    const before = new Set(readdirSync(dir));
    const result = compiler(["--fix", "old.me"], "", dir);
    const produced = readdirSync(dir).filter((f) => !before.has(f));
    assert.equal(result.code, 0, result.stdout);
    assert.equal(produced.length, 1, `file one result bjanb library2: ${produced}`);
    const fixed = readFileSync(join(dir, produced[0]), "utf-8");
    assert.notEqual(fixed, read("old.me"));
    // الصيغ القديمة (أخطاء منذ 0.8.0، وتحذيرات قبله) زالت؛ ويبقى ما ليس صيغة قديمة، كتحذير الدالة غير المستدعاة
    const before_: CheckResult = check(read("old.me"), [], join(dir, "old.me"));
    const left: CheckResult = check(fixed, [], join(dir, "old.me"));
    const oldForms = (r: CheckResult) => r.summary.errors + r.summary.warnings;
    assert.ok(oldForms(left) < oldForms(before_), `${oldForms(before_)} ← ${oldForms(left)}`);
    assert.equal(left.summary.errors, 0);
    assert.equal(readFileSync(join(dir, "old.me"), "utf-8"), read("old.me"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("المجمّع والعقد: meem --version --json يعطي رقم العقد الذي بُني عليه المحرر", () => {
  const line = compiler(["--version"]).stdout.trim();
  // الإصدار، ومعه في الحزم الحديثة رقم البناء (meem 0.4.0+583fb05)
  assert.match(line, /^meem \d+\.\d+\.\d+(\+[0-9a-f]+)?$/);
  const info = JSON.parse(compiler(["--version", "--json"]).stdout);
  assert.match(info.version, /^\d+\.\d+\.\d+$/, "alisdar in JSON no number albnaa (freed yqarnh balmthbt)");
  // عقد الحزمة المثبَّتة هو ما بُني عليه المحرر (SUPPORTED_CONTRACT في compiler.rs)
  const supported = Number(/pub const SUPPORTED_CONTRACT: u64 = (\d+);/.exec(readFileSync(join(process.cwd(), "src-tauri/src/compiler.rs"), "utf-8"))![1]);
  assert.equal(info.contract, supported, "aqd aladwat aldhy ydamh freed (SUPPORTED_CONTRACT in compiler.rs)");
  // صيغة --check --json: 2 حتى 0.7.x، و3 منذ العقد 2 (حقل id، وحُذف deprecated)
  assert.equal(info.check_json, info.contract >= 2 ? 3 : 2);
  assert.equal(tables().info.contract, info.contract);
  for (const feature of ["check", "stdin", "modules", "list-module"]) assert.ok(tables().info.features.includes(feature), feature);
});

// ------------------------------------------------------------------ العرض المضغوط لقائمة المشاكل
import { groupProblems as groupOf, oneLine as oneLineOf, splitSourceLine as splitOf } from "../src/language/problems";

test("قائمة المشاكل: المتكرر يُجمع صفاً واحداً، والنص يُختصر إلى سطر، والسطر المصدري يُقسم حول الخطأ", () => {
  const make = (message: string, line: number, severity: "error" | "warning" = "error", file = "a.me") =>
    ({ main: "a.me", file, label: file, related: [], diag: { severity, phase: "semantic", phase_label: "semantic", message, line, column: 1, length: 1, hint: null, notes: [] } });
  const groups = groupOf([make("س غير معرف", 1), make("ص غير معرف", 2), make("س غير معرف", 5), make("س غير معرف", 9), make("س غير معرف", 3, "warning"), make("س غير معرف", 4, "error", "b.me")]);
  assert.deepEqual(groups.map((g) => [g.first.diag.line, g.items.length]), [[1, 3], [2, 1], [3, 1], [4, 1]]);
  assert.deepEqual(groups[0].items.map((p) => p.diag.line), [1, 5, 9]);
  assert.equal(groupOf([]).length, 0);
  assert.equal(oneLineOf("  first line\n   second line\t\tlast "), "first line second line last");
  assert.deepEqual(splitOf("print(x + unknown)", 11, 7), ["print(x + ", "unknown", ")"]);
  assert.deepEqual(splitOf("print(x)", 40, 3), ["print(x)", "", ""], "عمود بعد نهاية السطر");
  assert.deepEqual(splitOf("😀ab", 2, 1), ["😀", "a", "b"], "العمود بالأحرف لا بوحدات UTF-16");
});
