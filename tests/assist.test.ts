import assert from "node:assert/strict";
import { test } from "node:test";
import { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { ModuleCandidate, ModuleInfo, ModuleServices, completionPlace, completionSource, resolvedSnippets, snippetCompletions } from "../src/language/assist";
import { endsWithColon } from "../src/language/indent";
import { buildMode } from "../src/language/mode";
import { buildOutline, expressionBefore, structOf, typeOfExpression } from "../src/language/outline";
import { join } from "node:path";
import { commonTypes } from "../src/language/info";
import { HAS_PROGRAMS, PROGRAMS, check, compiler, tables } from "./helpers";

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
function complete(lastLine: string, explicit = false, program = PROGRAM, services?: ModuleServices): Promise<CompletionResult | null> {
  const t = tables();
  const doc = program + lastLine.replace("|", "");
  const pos = program.length + lastLine.indexOf("|");
  const state = EditorState.create({ doc, extensions: [buildMode(t)] });
  return completionSource(t, services)(new CompletionContext(state, pos, explicit));
}
const labels = (r: CompletionResult | null) => (r?.options ?? []).map((o) => o.label);

test("المخطط: الهياكل وحقولها والدوال والمتغيرات بأنواعها", async () => {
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

test("استنباط نوع التعبير قبل النقطة", async () => {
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

test("موضع الإكمال", async () => {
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
  assert.equal(completionPlace("س = ا +", t), "general");
  assert.equal(completionPlace("س = ", t), "general");
  assert.equal(completionPlace("جدول[", t), "general");
  assert.equal(completionPlace("اطبع(س ", t), "general");
  for (const w of t.constWords) assert.equal(completionPlace(`${w} حد `, t), "type");
  for (const kw of t.info.keywords) {
    if (!kw.contextual && kw.word !== "_") assert.equal(completionPlace(`${kw.word} `, t), t.importWords.has(kw.word) ? "import" : "general", kw.word);
  }
});

test("في موضع النوع: الأنواع وأسماء هياكل الملف فقط", async () => {
  const t = tables();
  const expected = new Set([...t.info.types.map((x) => x.word), "نقطة", "عقدة"]);
  for (const line of ["جديد_ م|", "    ج قائمة[|", "داله ف(ا |", "داله ف(ا عدد) |", "ف قاموس[نص, مؤ|"]) {
    const got = labels(await complete(line, true));
    assert.deepEqual(new Set(got), expected, line);
  }
  // لا يُفتح تلقائياً قبل كتابة حرف
  assert.equal(await complete("جديد_ |", false), null);
});

test("بعد النقطة: حقول الهيكل أو ما يشير إليه المؤشر", async () => {
  assert.deepEqual(labels(await complete("اطبع(ن.|")), ["س", "ص"]);
  assert.deepEqual(labels(await complete("م.|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(await complete("م.التالي.مو|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(await complete("محتوى(م).|")), ["قيمة", "موقع", "التالي", "ابناء"]);
  assert.deepEqual(labels(await complete("نقاط[0].|")), ["س", "ص"]);
  assert.deepEqual(labels(await complete("س = م.موقع.|")), ["س", "ص"]);
  // نوع غير معروف: حقول كل الهياكل بلا تكرار
  assert.deepEqual(labels(await complete("مجهول.|")), ["س", "ص", "قيمة", "موقع", "التالي", "ابناء"]);
  // العدد الكسري والدمج ليسا وصولاً إلى حقل
  assert.equal(await complete("س = 3.|"), null);
  assert.ok(labels(await complete("س = ن +|", true)).includes(tables().info.builtins[0].name), "بعد + إكمال عام لا حقول");
});

test("الإكمال العام: كل كلمات المجمّع وأسماء الملف", async () => {
  const t = tables();
  const got = new Set(labels(await complete("س = |", true)));
  for (const kw of t.info.keywords) if (kw.word !== "_") assert.ok(got.has(kw.word), kw.word);
  for (const c of t.info.compound_keywords) assert.ok(got.has(c.words), c.words);
  for (const x of t.info.types) assert.ok(got.has(x.word), x.word);
  for (const c of t.info.constants) assert.ok(got.has(c.word), c.word);
  for (const b of t.info.builtins) assert.ok(got.has(b.name), b.name);
  for (const name of ["نقطة", "عقدة", "ابحث", "ن", "م", "نقاط", "فريق", "عنصر", "عدّاد", "ق", "حد"]) assert.ok(got.has(name), name);
  // لا إكمال داخل نص أو تعليق
  assert.equal(await complete('س = "نص ا|', true), null);
  assert.equal(await complete("# تعليق ا|", true), null);
});

test("القوالب: في أول الجملة فقط، وكل قالب برنامج يقبله المجمّع", async () => {
  const t = tables();
  const snippets = snippetCompletions(t);
  assert.ok(snippets.length >= 5, "هيكل، داله، مؤشر، حلقة، حالات");
  const atStart = (await complete("هي|"))!.options.filter((o) => o.detail === "قالب").map((o) => o.label);
  assert.deepEqual(atStart, snippets.map((s) => s.label));
  assert.deepEqual((await complete("س = هي|"))!.options.filter((o) => o.detail === "قالب"), []);
  for (const s of snippets) {
    // نص القالب بعد ملء مواضعه بأسمائها المقترحة (كما يُعرض في وصفه) يجب أن يكون صيغة صالحة
    const body = String(s.info).split("\n").slice(1).map((line) => (line.trim() === "" ? "    اطبع(1)" : line)).join("\n");
    const errors = check(body + "\n").diagnostics.filter((d) => d.phase !== "semantic" && d.severity === "error");
    assert.deepEqual(errors.map((d) => `${d.line}:${d.column} ${d.message}`), [], `${s.label}:\n${body}`);
  }
});

// قوالب 0.7.0 (من الكتاب المرجعي في مستودع المجمّع). لا تظهر إلا إن وصف المجمّع كلماتها كلها.
const V070 = ["تعداد", "اخطاء", "داله !", "والا", "خطر", "ساحة", "رتب_ب"];

/** القالب بعد ملء مواضعه بأسمائها المقترحة، كما يُكتب في الملف (الإزاحة 4 مسافات). */
const expanded = (s: { info?: unknown }) => String(s.info).split("\n").slice(1).join("\n");

test("قوالب 0.7.0: تظهر بنصوص الكتاب حين يصف المجمّع كلماتها، وتختفي بغياب أي كلمة", () => {
  const t = tables();
  // وصف لغة فيه كلمات 0.7.0 كلها (ما لا يصفه المجمّع المثبَّت يُضاف هنا)
  const keywords = new Map(t.keywords);
  for (const w of ["تعداد", "اخطاء", "خطأ", "والا", "خطر", "خاتمه"]) {
    if (!keywords.has(w)) keywords.set(w, { word: w } as never);
  }
  const builtins = new Map(t.builtins);
  for (const w of ["احجز_خام", "ساحة", "اعد", "رتب_ب"]) if (!builtins.has(w)) builtins.set(w, { name: w } as never);
  const types = new Map(t.types);
  if (!types.has("عدد32")) types.set("عدد32", "");
  const constants = new Map(t.constants);
  if (!constants.has("الافتراضي")) constants.set("الافتراضي", "");
  const full = snippetCompletions({ ...t, keywords, builtins, types, constants });
  const byLabel = new Map(full.map((s) => [s.label, expanded(s)]));
  // أسماء الأنواع كما يصفها المجمّع (عدد حتى 0.11، عدد64 منذ 0.12)، والتحويل من نص (عدد(…) ثم حلل(…, النوع))
  const { int } = commonTypes(t);
  const parse = int === "عدد" ? 'عدد("٤٢")' : `حلل("٤٢", ${int})`;
  assert.deepEqual(V070.filter((l) => !byLabel.has(l)), [], "قوالب 0.7.0 الناقصة");
  // نصوص الكتاب: التعداد (12-enums)، الأخطاء و!ن و والا مع حالات (13-errors)، خطر (09-low-level)، الساحة مع خاتمه (08-memory)
  assert.equal(byLabel.get("تعداد"), "تعداد لون:\n    احمر\n    اخضر");
  assert.equal(byLabel.get("اخطاء"), "اخطاء:\n    غير_صالح");
  assert.equal(byLabel.get("داله !"), `داله نصف(ن ${int}) !${int}:\n    اذا ن < 0:\n        ارجع خطأ.خارج_المدى\n    ارجع ن / 2`);
  assert.equal(byLabel.get("والا"), `ناتج = ${parse} والا خ:\n    حالات خ:\n        حاله خطأ.صيغة_خاطئة:\n            0\n        حاله _:\n            -1`);
  assert.equal(byLabel.get("خطر"), "خطر:\n    م = احجز_خام(عدد32, 4)\n    م[0] = 1\n    حرر(م)");
  assert.equal(byLabel.get("ساحة"), "ساحه = ساحة(الافتراضي)\nخاتمه اعد(ساحه)");
  assert.equal(byLabel.get("رتب_ب"), `داله قبل(ا ${int}, ب ${int}) منطقي:\n    ارجع ا < ب\nارقام قائمة[${int}] = [3, 1, 2]\nرتب_ب(ارقام, قبل)`);
  // غياب كلمة واحدة يخفي قالبها وحده
  const noEnum = new Map(keywords);
  noEnum.delete("تعداد");
  const partial = snippetCompletions({ ...t, keywords: noEnum, builtins, types, constants }).map((s) => s.label);
  assert.ok(!partial.includes("تعداد") && partial.includes("اخطاء"), partial.join("، "));
});

test("قوالب 0.7.0 على المجمّع المثبَّت: كل ما يظهر منها برنامج يقبله بلا خطأ واحد", () => {
  const shown = snippetCompletions(tables()).filter((s) => V070.includes(s.label));
  for (const s of shown) {
    const errors = check(expanded(s) + "\n").diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors.map((d) => `${d.line}:${d.column} ${d.message}`), [], `${s.label}:\n${expanded(s)}`);
  }
  // يُطبع ما ظهر وما اختفى ليُرى في سجل الاختبار (على 0.6.0 تختفي كلها: كلماتها جديدة)
  console.log(`قوالب 0.7.0 الظاهرة على المجمّع المثبَّت: ${shown.map((s) => s.label).join("، ") || "لا شيء"}`);
});

test("الإزاحة التلقائية: بعد كل سطر ينتهي بنقطتين", async () => {
  const comment = tables().info.comment;
  for (const line of ["هيكل نقطة:", "داله ف(ا عدد) قائمة[عدد]:", "اذا س > 1:   # تعليق", "حالات ح:", "    حاله 'ا' او 'ب':", "غير ذلك:", "لكل ع في مدى(3):"]) {
    assert.equal(endsWithColon(line, comment), true, line);
  }
  for (const line of ['اطبع("نص:")', "د = {1: 2}", "س = 1 # ملاحظة:", "ق قائمة[نص]"]) {
    assert.equal(endsWithColon(line, comment), false, line);
  }
});

// ---------------------------------------------------------------- الوحدات (من ملفات القبول في المجمّع)

const MULTI = join(PROGRAMS, "متعدد");
const needsPrograms = { skip: !HAS_PROGRAMS };

/** الخدمتان كما تقدّمهما الخلفية، من المجمّع الحي في مجلد ملفات القبول. */
const services: ModuleServices = {
  moduleInfo: async (spec) => {
    const r = compiler(["--list-module", spec, "--json"], "", MULTI);
    return r.code === 0 ? (JSON.parse(r.stdout) as ModuleInfo) : null;
  },
  availableModules: async (): Promise<ModuleCandidate[]> =>
    (JSON.parse(compiler(["--list-modules", join(MULTI, "17_مكتبات_المشروع.م"), "--json"]).stdout) as { modules: ModuleCandidate[] }).modules,
};
const withModules = (program: string, lastLine: string, explicit = false) => complete(lastLine, explicit, program, services);

test("المخطط: أسطر الاستيراد بأسمائها، و«خاص» قبل تعريف", () => {
  const o = buildOutline('استورد مكتبه\nاستورد "ادوات/هندسة.م" باسم ه\nاستورد شكل1 باسم ش\nخاص داله مساعدة(س عدد) عدد:\n    ارجع س\nخاص ثابت حد عدد = 9\nخاص = 5\n', tables());
  assert.deepEqual(o.imports, [
    { module: "مكتبه", spec: "مكتبه", quoted: false },
    { module: "ه", spec: "ادوات/هندسة.م", quoted: true },
    { module: "ش", spec: "شكل1", quoted: false },
  ]);
  assert.ok(o.functions.has("مساعدة"));
  // تصريح دالة خارجية يدخل المخطط كأي دالة
  const outer = tables().info.keywords.find((k) => k.role === "extern_declaration");
  if (outer) {
    const ffi = buildOutline(`${outer.word} "m" داله جذر(س كسر) كسر باسم "sqrt"\n`, tables());
    assert.deepEqual(ffi.functions.get("جذر"), { name: "جذر", params: [{ name: "س", type: "كسر" }], returns: "كسر" });
  }
  assert.equal(o.variables.get("حد")?.kind, "constant");
  // «خاص» اسماً لمتغير ما دامت سياقية (حتى 0.10)؛ ومنذ 0.11 محجوزة (E0433)، فلا متغير بها في المخطط
  const priv = tables().info.keywords.find((k) => k.role === "private_modifier");
  assert.equal(o.variables.get("خاص")?.kind, priv?.contextual === false ? undefined : "variable");
});

test("بعد «وحدة.»: أعضاؤها العلنية من --list-module، دون الخاص", needsPrograms, async () => {
  const members = labels(await withModules("استورد اسرار\n", "س = اسرار.|"));
  const info = (await services.moduleInfo("اسرار"))!;
  const expected = [...info.functions, ...info.structs, ...info.constants].map((m) => m.name);
  assert.deepEqual(members.sort(), expected.sort());
  assert.ok(members.includes("علنية") && members.includes("حد_علني"), String(members));
  for (const hidden of ["مساعدة", "حد_سري", "داخلي"]) assert.equal(members.includes(hidden), false, hidden);
  // بالاسم البديل، وبالمسار المقتبس
  assert.deepEqual(labels(await withModules('استورد "ادوات/هندسة.م" باسم ه\n', "اطبع(ه.|")).sort(), ["مساحة", "محيط", "مستطيل"].sort());
  assert.deepEqual(labels(await withModules('استورد "ادوات/هندسة"\n', "م = هندسة.مس|")).sort(), ["مساحة", "محيط", "مستطيل"].sort());
  // وحدة لم تُستورد: لا أعضاء؛ ومتغير عادي بالاسم نفسه يبقى إكمال حقول
  assert.equal(await withModules("س = 1\n", "اسرار.|"), null);
});

test("النوع المؤهَّل «وحدة.هيكل» في موضع النوع: هياكل الوحدة فقط", needsPrograms, async () => {
  const program = "استورد شكل1\nاستورد شكل2\n";
  assert.deepEqual(labels(await withModules(program, "ب شكل2.|")), ["نقطة"]);
  assert.deepEqual(labels(await withModules(program, "نقاط قائمة[شكل1.|")), ["نقطة"]);
  assert.deepEqual(labels(await withModules(program, "داله ف(ق شكل1.|")), ["نقطة"]);
  // في موضع النوع بلا نقطة: الأنواع، وهياكل الوحدات، وأسماء الوحدات نفسها
  const inType = labels(await withModules(program, "ب |", true));
  for (const name of ["شكل1", "شكل2", "نقطة", ...tables().info.types.map((t) => t.word)]) assert.ok(inType.includes(name), name);
  // خارج موضع النوع: دوال الوحدة أيضاً
  assert.ok(labels(await withModules(program, "س = شكل1.|")).includes("مجموع"));
});

test("حقول هيكل مستورد بعد النقطة، والأسماء المستوردة في الإكمال العام", needsPrograms, async () => {
  const program = 'استورد "ادوات/هندسة"\nاستورد شكل1\nم = مستطيل(3, 4)\nن = شكل1.نقطة(1, 2)\nق قائمة[شكل1.نقطة] = [ن]\n';
  assert.deepEqual(labels(await withModules(program, "اطبع(م.|")), ["عرض", "ارتفاع"]);
  assert.deepEqual(labels(await withModules(program, "اطبع(ن.|")), ["س", "ص"]);
  assert.deepEqual(labels(await withModules(program, "اطبع(ق[0].|")), ["س", "ص"]);
  assert.deepEqual(labels(await withModules(program, "اطبع(هندسة.مستطيل(1, 2).|")), ["عرض", "ارتفاع"]);
  const general = labels(await withModules(program, "س = |", true));
  for (const name of ["هندسة", "شكل1", "مساحة", "محيط", "مستطيل", "مجموع"]) assert.ok(general.includes(name), name);
});

test("بعد كلمة الاستيراد: الوحدات المتاحة، بالاسم أو بالمسار المقتبس", needsPrograms, async () => {
  const t = tables();
  for (const imp of t.importWords) {
    assert.equal(completionPlace(`${imp} `, t), "import");
    const result = await withModules("", `${imp} |`, true);
    const listed = await services.availableModules();
    // ما يجده «استورد اسم»: القياسية، وما بجوار الملف، ومكتبات/ — دون المحجوب
    assert.deepEqual(result!.options.map((o) => o.label).sort(), listed.filter((m) => !m.shadowed).map((m) => m.name).sort());
    for (const name of ["مكتبه", "مشتركة", ...listed.filter((m) => m.origin === "standard").map((m) => m.name)]) {
      assert.ok(result!.options.some((o) => o.label === name), name);
    }
    assert.ok(listed.some((m) => m.origin === "standard"), "المكتبة القياسية في القائمة");
    assert.equal(completionPlace(`س = ${imp} `, t), "general");
  }
  assert.equal(await complete("استورد |", true), null, "بلا خدمات: لا اقتراح");
});

test("تصريح «خارجي»: أنواع تواقيعه في الإكمال داخل التوقيع فقط، وقالبه", async () => {
  const t = tables();
  const [extern] = [...t.externWords];
  assert.ok(extern && t.externTypes.size > 0, "extern_types من وصف اللغة");
  const onlyExtern = [...t.externTypes.keys()].filter((w) => !t.types.has(w));
  assert.ok(onlyExtern.length > 0);
  assert.equal(completionPlace(`${extern} "m" داله جذر(س `, t), "type");
  assert.equal(completionPlace(`${extern} داله جذر(س كسر) `, t), "type");
  const inside = labels(await complete(`${extern} "m" داله جذر(س |`, true, ""));
  for (const w of onlyExtern) assert.ok(inside.includes(w), w);
  for (const w of t.info.types.map((x) => x.word)) assert.ok(inside.includes(w), w);
  // خارج توقيع «خارجي» أنواعه الخاصة أسماء عادية: لا تُقترح نوعاً
  const outside = labels(await complete("داله جذر(س |", true, ""));
  for (const w of onlyExtern) assert.equal(outside.includes(w), false, w);
  assert.ok(snippetCompletions(t).some((s) => s.label === extern), "قالب خارجي");
});

test("القوالب بأسماء المجمّع الحالي: كل قالب بعد ملء مواضعه بلا خطأ لفظي ولا نحوي", () => {
  const t = tables();
  const snippets = resolvedSnippets(t);
  assert.ok(snippets.length >= 8, `قوالب: ${snippets.map((s) => s.label)}`);
  for (const s of snippets) {
    // #{نص} يُملأ بنصه، والموضع الفارغ (جسم الكتلة) بجملة، و\t إزاحة بوحدة المجمّع
    const source = s.template.replace(/#\{\}/g, "اطبع(1)").replace(/#\{([^}]*)\}/g, "$1").replace(/\t/g, " ".repeat(t.indentUnit)) + "\n";
    const wrong = check(source).diagnostics.filter((d) => d.phase === "lexical" || d.phase === "syntax");
    assert.deepEqual(wrong.map((d) => `${d.id ?? ""} ${d.message}`), [], `القالب «${s.label}»:\n${source}`);
  }
});

test("المخطط: الدالة المعمَّمة (0.15) باسمها ومعاملاتها بعد معاملات النوع", () => {
  const o = buildOutline("داله اكبر[ن](ا ن, ب ن) ن:\n    ارجع ا\nداله بدل[ن, م](ا ن, ب م) م:\n    ارجع ب\n", tables());
  assert.deepEqual(o.functions.get("اكبر"), { name: "اكبر", params: [{ name: "ا", type: "ن" }, { name: "ب", type: "ن" }], returns: "ن" });
  assert.deepEqual(o.functions.get("بدل")?.params.map((p) => p.type), ["ن", "م"]);
});

test("الإكمال بعد «تعداد.»: أعضاؤه بترتيبها، والحمولة في التفصيل (الاتحاد الموسوم)، والمعمَّم بوسائطه", async () => {
  const plain = "تعداد لون:\n    احمر\n    اخضر\n    ازرق = 7\n";
  assert.deepEqual(labels(await complete("س = لون.|", false, plain)), ["احمر", "اخضر", "ازرق"]);
  const tagged = "تعداد شكل:\n    دائرة(نق كسر64)\n    مستطيل(ع كسر64, ط كسر64)\n    فارغ\n";
  const shapes = (await complete("س = شكل.|", false, tagged))!.options;
  assert.deepEqual(shapes.map((o) => [o.label, o.detail]), [["دائرة", "(نق كسر64)"], ["مستطيل", "(ع كسر64, ط كسر64)"], ["فارغ", "عضو"]]);
  const generic = "تعداد نتيجة[ن]:\n    تم(قيمة ن)\n    فشل(كود عدد64)\n";
  assert.deepEqual(labels(await complete("ر = نتيجة.|", false, generic)), ["تم", "فشل"]);
  assert.deepEqual(labels(await complete("ر = نتيجة[عدد64].|", false, generic)), ["تم", "فشل"]);
});

test("الإكمال بعد «ن.» لصف: حقوله من نوع إرجاع الدالة أو من نوع المتغير المكتوب", async () => {
  const fn = "داله قسم(ا عدد64, ب عدد64) (خارج عدد64, باقي عدد64):\n    ارجع (ا / ب, ا % ب)\nن = قسم(7, 2)\n";
  const fields = (await complete("اطبع(ن.|)", false, fn))!.options;
  assert.deepEqual(fields.map((o) => [o.label, o.detail]), [["خارج", "عدد64"], ["باقي", "عدد64"]]);
  const typed = "ز (س عدد64, ص عدد64) = (3, 4)\n";
  assert.deepEqual(labels(await complete("اطبع(ز.|)", false, typed)), ["س", "ص"]);
  // ويقبل «!» قبل الصف (دالة قد تفشل) و«؟» بعده
  const fallible = "داله ف() !(ا عدد64, ب نص):\n    ارجع (1, \"س\")\nم (اسم نص, عمر عدد64)؟ = لاشيء\n";
  assert.deepEqual(buildOutline(fallible, tables()).functions.get("ف")?.returns, "(ا عدد64, ب نص)");
  assert.deepEqual(labels(await complete("اطبع(م.|)", false, fallible)), ["اسم", "عمر"]);
});
