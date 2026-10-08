import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { completionPlace, completionSource, snippetCompletions } from "../src/language/assist";
import { endsWithColon } from "../src/language/indent";
import { buildMode } from "../src/language/mode";
import { buildOutline, expressionBefore, structOf, typeOfExpression } from "../src/language/outline";
import { check, tables } from "./helpers";

const PROGRAM = [
  "هيكل نقطة:",
  "    س عدد",
  "    ص عدد = 0",
  "هيكل عقدة:",
  "    قيمة عدد",
  "    موقع نقطة = نقطة(0, 0)",
  "    التالي مؤشر[عقدة] = لاشيء",
  "    ابناء قائمة[عقدة] = []",
  "داله ابحث(ق مؤشر[عقدة], حد عدد) مؤشر[عقدة]:",
  "    ارجع ق",
  "ن = نقطة(1, 2)",
  "م مؤشر[عقدة] = جديد(عقدة(1))",
  "نقاط قائمة[نقطة] = []",
  "فريق قاموس[نص, مؤشر[عقدة]] = {}",
  "وجد = ابحث(م, 3)",
  "لكل عنصر في نقاط:",
  "    اطبع(عنصر)",
  "عدّاد = 0",
  "",
].join("\n");

/** اقتراحات الإكمال عند موضع العلامة | في آخر سطر يُلحق بالبرنامج. */
function complete(lastLine: string, explicit = false, program = PROGRAM): CompletionResult | null {
  const t = tables();
  const doc = program + lastLine.replace("|", "");
  const pos = program.length + lastLine.indexOf("|");
  const state = EditorState.create({ doc, extensions: [buildMode(t)] });
  return completionSource(t)(new CompletionContext(state, pos, explicit)) as CompletionResult | null;
}
const labels = (r: CompletionResult | null) => (r?.options ?? []).map((o) => o.label);

test("المخطط: الهياكل وحقولها والدوال والمتغيرات بأنواعها", () => {
  const o = buildOutline(PROGRAM, tables());
  assert.deepEqual([...o.structs.keys()], ["نقطة", "عقدة"]);
  assert.deepEqual(o.structs.get("عقدة")!.fields, [
    { name: "قيمة", type: "عدد" }, { name: "موقع", type: "نقطة" },
    { name: "التالي", type: "مؤشر[عقدة]" }, { name: "ابناء", type: "قائمة[عقدة]" },
  ]);
  assert.deepEqual(o.functions.get("ابحث"), {
    name: "ابحث", params: [{ name: "ق", type: "مؤشر[عقدة]" }, { name: "حد", type: "عدد" }], returns: "مؤشر[عقدة]",
  });
  assert.equal(o.variables.get("م")!.type, "مؤشر[عقدة]");
  assert.equal(o.variables.get("فريق")!.type, "قاموس[نص, مؤشر[عقدة]]");
  assert.equal(o.variables.get("عنصر")!.kind, "loop");
  assert.ok(o.variables.has("عدّاد"), "اسم بتشكيل");
});

test("استنباط نوع التعبير قبل النقطة", () => {
  const t = tables();
  const o = buildOutline(PROGRAM, t);
  const struct = (expr: string) => structOf(typeOfExpression(expr, o, t), o)?.name ?? null;
  assert.equal(struct("ن"), "نقطة");                       // من الإنشاء
  assert.equal(struct("م"), "عقدة");                       // مؤشر إلى هيكل: فك تلقائي
  assert.equal(struct("م.التالي.التالي"), "عقدة");
  assert.equal(struct("م.موقع"), "نقطة");
  assert.equal(struct("محتوى(م)"), "عقدة");
  assert.equal(struct("نقاط[0]"), "نقطة");
  assert.equal(struct('فريق["قائد"]'), "عقدة");
  assert.equal(struct("م.ابناء[2].موقع"), "نقطة");
  assert.equal(struct("وجد"), "عقدة");                     // من نوع إرجاع الدالة
  assert.equal(struct("عنصر"), "نقطة");                    // متغير حلقة على قائمة[نقطة]
  assert.equal(struct("ق"), "عقدة");                       // معامل
  assert.equal(struct("عدّاد"), null);
  assert.equal(expressionBefore("اطبع(نقاط[1].موقع", t), "نقاط[1].موقع");
  assert.equal(expressionBefore("س = محتوى(م)", t), "محتوى(م)");
  assert.equal(expressionBefore("ا + ب.ج", t), "ب.ج");
});

test("موضع الإكمال", () => {
  const t = tables();
  assert.equal(completionPlace("", t), "statement");
  assert.equal(completionPlace("    ", t), "statement");
  assert.equal(completionPlace("م ", t), "type");
  assert.equal(completionPlace("    حقل ", t), "type");
  assert.equal(completionPlace("م مؤشر[", t), "type");
  assert.equal(completionPlace("ف قاموس[نص, ", t), "type");
  assert.equal(completionPlace("ف قاموس[نص, مؤشر[", t), "type");
  assert.equal(completionPlace("داله ف(ا ", t), "type");
  assert.equal(completionPlace("داله ف(ا عدد, ب ", t), "type");
  assert.equal(completionPlace("داله ف(ا عدد) ", t), "type");
  assert.equal(completionPlace("داله ف(", t), "general");
  assert.equal(completionPlace("م.", t), "member");
  assert.equal(completionPlace("س = ا ..", t), "general");
  assert.equal(completionPlace("س = ", t), "general");
  assert.equal(completionPlace("جدول[", t), "general");
  assert.equal(completionPlace("اطبع(س ", t), "general");
  for (const w of t.constWords) assert.equal(completionPlace(`${w} حد `, t), "type");
  for (const kw of t.info.keywords) {
    if (!kw.contextual && kw.word !== "_") assert.equal(completionPlace(`${kw.word} `, t), "general", kw.word);
  }
});

test("في موضع النوع: الأنواع وأسماء هياكل الملف فقط", () => {
  const t = tables();
  const expected = new Set([...t.info.types.map((x) => x.word), "نقطة", "عقدة"]);
  for (const line of ["جديد_ م|", "    ج قائمة[|", "داله ف(ا |", "داله ف(ا عدد) |", "ف قاموس[نص, مؤ|"]) {
    const got = labels(complete(line, true));
    assert.deepEqual(new Set(got), expected, line);
  }
  // لا يُفتح تلقائياً قبل كتابة حرف
  assert.equal(complete("جديد_ |", false), null);
});

test("بعد النقطة: حقول الهيكل أو ما يشير إليه المؤشر", () => {
  assert.deepEqual(labels(complete("اطبع(ن.|")), ["س", "ص"]);
  assert.deepEqual(labels(complete("م.|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(complete("م.التالي.مو|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(complete("محتوى(م).|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(complete("نقاط[0].|")), ["س", "ص"]);
  assert.deepEqual(labels(complete("س = م.موقع.|")), ["س", "ص"]);
  // نوع غير معروف: حقول كل الهياكل بلا تكرار
  assert.deepEqual(labels(complete("مجهول.|")), ["س", "ص", "قيمة", "موقع", "التالي", "ابناء"]);
  // العدد الكسري والدمج ليسا وصولاً إلى حقل
  assert.equal(complete("س = 3.|"), null);
  assert.ok(labels(complete("س = ن ..|", true)).includes(tables().info.builtins[0].name), "بعد .. إكمال عام لا حقول");
});

test("الإكمال العام: كل كلمات المجمّع وأسماء الملف", () => {
  const t = tables();
  const got = new Set(labels(complete("س = |", true)));
  for (const kw of t.info.keywords) if (kw.word !== "_") assert.ok(got.has(kw.word), kw.word);
  for (const c of t.info.compound_keywords) assert.ok(got.has(c.words), c.words);
  for (const x of t.info.types) assert.ok(got.has(x.word), x.word);
  for (const c of t.info.constants) assert.ok(got.has(c.word), c.word);
  for (const b of t.info.builtins) assert.ok(got.has(b.name), b.name);
  for (const name of ["نقطة", "عقدة", "ابحث", "ن", "م", "نقاط", "فريق", "عنصر", "عدّاد", "ق", "حد"]) assert.ok(got.has(name), name);
  // لا إكمال داخل نص أو تعليق
  assert.equal(complete('س = "نص ا|', true), null);
  assert.equal(complete("# تعليق ا|", true), null);
});

test("القوالب: في أول الجملة فقط، وكل قالب برنامج يقبله المجمّع", () => {
  const t = tables();
  const snippets = snippetCompletions(t);
  assert.ok(snippets.length >= 5, "هيكل، داله، مؤشر، حلقة، حالات");
  const atStart = complete("هي|")!.options.filter((o) => o.detail === "قالب").map((o) => o.label);
  assert.deepEqual(atStart, snippets.map((s) => s.label));
  assert.deepEqual(complete("س = هي|")!.options.filter((o) => o.detail === "قالب"), []);
  for (const s of snippets) {
    // نص القالب بعد ملء مواضعه بأسمائها المقترحة (كما يُعرض في وصفه) يجب أن يكون صيغة صالحة
    const body = String(s.info).split("\n").slice(1).map((line) => (line.trim() === "" ? "    اطبع(1)" : line)).join("\n");
    const errors = check(body + "\n").diagnostics.filter((d) => d.phase !== "semantic" && d.severity === "error");
    assert.deepEqual(errors.map((d) => `${d.line}:${d.column} ${d.message}`), [], `${s.label}:\n${body}`);
  }
});

test("الإزاحة التلقائية: بعد كل سطر ينتهي بنقطتين", () => {
  const comment = tables().info.comment;
  for (const line of ["هيكل نقطة:", "داله ف(ا عدد) قائمة[عدد]:", "اذا س > 1:   # تعليق", "حالات ح:", "    حاله 'ا' او 'ب':", "غير ذلك:", "لكل ع في مدى(3):"]) {
    assert.equal(endsWithColon(line, comment), true, line);
  }
  for (const line of ['اطبع("نص:")', "د = {1: 2}", "س = 1 # ملاحظة:", "ق قائمة[نص]"]) {
    assert.equal(endsWithColon(line, comment), false, line);
  }
});
