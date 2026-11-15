import assert from "node:assert/strict";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { positionOf, toEditorDiagnostics } from "../src/language/diagnostics";
import { commonTypes } from "../src/language/info";
import { check, tables } from "./helpers";

/** العلامات كما تظهر في المحرر: «النص المعلَّم | الشدة | أول سطر من الرسالة». */
function marks(source: string, extra: string[] = []) {
  const doc = Text.of(source.split("\n"));
  const result = check(source, extra);
  return toEditorDiagnostics(doc, result.diagnostics).map((m, i) => ({
    text: doc.sliceString(m.from, m.to),
    severity: m.severity,
    line: doc.lineAt(m.from).number,
    wantLine: result.diagnostics[i].line,
    message: m.message.split("\n")[0],
  }));
}

test("العمود لا ينزاح مع التشكيل والأحرف خارج المستوى الأساسي", () => {
  // قبل الخطأ: تشكيل (كل حركة حرف مستقل عند المجمّع) ووجه تعبيري (وحدتا UTF-16 في المحرر، حرف واحد عند المجمّع)
  const cases: [string, string][] = [
    ['نَصٌّ = "مَرْحَبًا 😀 بِكُمْ" + غير_معرف', "غير_معرف"],
    ['س = "😀😀😀" + "𝒳" + مجهول', "مجهول"],
    ["اطبع(عَدَدٌ)", "عَدَدٌ"],
    ['اطبع("ـــ ﷺ ‏ ‎", ناقص)', "ناقص"],
    ['حرّك = 1\nس = "😀" + (حرّك + "مَدّ")', "+"],
  ];
  for (const [source, expected] of cases) {
    const got = marks(source);
    assert.ok(got.length >= 1, source);
    assert.ok(got.some((m) => m.text === expected && m.severity === "error"), `${source}\n← ${JSON.stringify(got)}`);
    for (const m of got) assert.equal(m.line, m.wantLine, source);
  }
});

test("التحذيرات تقع على موضعها وتُميَّز عن الأخطاء", () => {
  // التحذيران تحذيران في كل إصدار: تعريف يحجب اسماً مستورداً (E0271). (حجب دالة مدمجة ونتيجة «جديد» المهملة كانا
  // تحذيرين وصارا خطأين في 0.17، فلا يصلحان مثالاً للتحذير.)
  const { float } = commonTypes(tables());
  const source = [
    "استورد رياضيات",
    "هيكل شخص:",
    "    اسم",                               // صيغة قديمة: حقل بلا نوع
    `داله جذر(س ${float}) ${float}:`,       // يحجب جذر المستورد من رياضيات: تحذير
    "    ارجع س",
    `داله اس(س ${float}) ${float}:`,        // يحجب اس المستورد: تحذير ثانٍ
    "    ارجع س",
    "م[3] = [1, 2, 3]",                     // صيغة قديمة للمصفوفة
    'ش = شخص("ع")',
    "اطبع(ش, م, غير_معرف)",
  ].join("\n");
  const got = marks(source);
  const at = (line: number) => got.filter((m) => m.line === line);
  // الصيغة القديمة (حقل بلا نوع، والمصفوفة القديمة) خطأ منذ 0.8.0 وتحذير قبله
  const oldForm = (tables().info.contract ?? 1) >= 2 ? "error" : "warning";
  assert.deepEqual(at(3).map((m) => [m.text, m.severity]), [["اسم", oldForm]]);
  assert.deepEqual(at(4).map((m) => m.severity), ["warning"], JSON.stringify(at(4)));
  assert.deepEqual(at(6).map((m) => m.severity), ["warning"], JSON.stringify(at(6)));
  assert.equal(at(8)[0].severity, oldForm);
  assert.deepEqual(at(10).map((m) => [m.text, m.severity]), [["غير_معرف", "error"]]);
  // الوسم كما يكتبه المجمّع: [تحذير دلالي E0274] أو [خطأ دلالي E0138]؛ ولا وسم «صيغة مهجورة» بعد اليوم
  assert.ok(got.every((m) => (m.severity === "warning" ? m.message.startsWith("[تحذير") : m.message.startsWith("[خطأ"))));
  assert.ok(got.every((m) => !m.message.includes("مهجورة")), "وسم المهجور");
  // مع --strict يصير كل تحذير خطأ في الموضع نفسه
  const strict = marks(source, ["--strict"]);
  assert.ok(strict.length >= got.length && strict.every((m) => m.severity === "error"));
  assert.deepEqual(strict.filter((m) => m.line === 4 || m.line === 6).map((m) => [m.line, m.severity]), [[4, "error"], [6, "error"]]);
});

test("أخطاء لفظية ونحوية: موضع في نهاية السطر أو بعده لا يخرج عن السطر", () => {
  for (const source of ['س = "نص غير مغلق', "اذا س > 1\n    اطبع(1)", "اطبع(1,)", "س = 1 ؛", "   س = 1\n س = 2"]) {
    const doc = Text.of(source.split("\n"));
    const result = check(source);
    assert.ok(result.diagnostics.length > 0, source);
    for (const [i, m] of toEditorDiagnostics(doc, result.diagnostics).entries()) {
      const d = result.diagnostics[i];
      const line = doc.line(Math.min(Math.max(d.line, 1), doc.lines));
      assert.ok(m.from >= line.from && m.to <= line.to && m.from <= m.to, `${source} ← ${d.line}:${d.column}`);
    }
  }
});

test("علامة BOM في أول الملف لا تزيح عمود السطر الأول", () => {
  const source = "﻿اطبع(مجهول)\nاطبع(اخر)";
  assert.deepEqual(marks(source).map((m) => m.text), ["مجهول", "اخر"]);
  assert.equal(positionOf(Text.of(source.split("\n")), 1, 1), 1);
});

test("شدة لا يعرفها المحرر تُعرض ملاحظة، وموضع بلا سطر يُعرض في أول الملف", () => {
  const doc = Text.of(["اطبع(1)"]);
  const base = { phase: "x", phase_label: "تجريبي", message: "م", column: 1, length: 1, hint: null, notes: [] };
  const got = toEditorDiagnostics(doc, [
    { ...base, severity: "hint" as never, line: 1 },
    { ...base, severity: "error", line: 0, column: 0 },
    { ...base, severity: "warning", line: 99, column: 99 },
  ]);
  assert.deepEqual(got.map((m) => [m.from, m.to, m.severity]), [[0, 1, "info"], [0, 0, "error"], [7, 7, "warning"]]);
});

test("الصيغة المهجورة (حقل deprecated): تحذير يحمل معرّف الصيغة، وعلامته في المحرر مميّزة", () => {
  const source = 'س = "ا" .. "ب"\nاطبع(س)\n';
  const result = check(source);
  // المجمّع الذي حذف «..» نهائياً يعطي خطأ لا تحذير إهمال: يسقط هذا الفحص وحده
  const old = result.diagnostics.find((d) => d.deprecated);
  if (!old) return;
  assert.equal(old.severity, "warning");
  assert.equal(old.deprecated, "concat-dots");
  assert.ok((old.notes ?? []).some((n) => n.includes("صيغة مهجورة")), JSON.stringify(old.notes));
  const [mark] = toEditorDiagnostics(Text.of(source.split("\n")), [old]);
  assert.equal(mark.markClass, "cm-lint-deprecated");
  assert.ok(mark.message.startsWith("[صيغة مهجورة "), mark.message);
  assert.equal(source.slice(mark.from, mark.to), "..");
  // البديل لا تحذير عليه
  assert.equal(check('س = "ا" + "ب"\nاطبع(س, نص(5))\n').diagnostics.length, 0);
});
