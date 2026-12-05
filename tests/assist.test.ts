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
  "struct point:",
  "    x i64",
  "    y i64 = 0",
  "struct node:",
  "    value i64",
  "    site point = point(0, 0)",
  "    next pointer[node] = nil",
  "    children list[node] = []",
  "func find(q pointer[node], limit i64) pointer[node]:",
  "    return q",
  "n = point(1, 2)",
  "m pointer[node] = new(node(1))",
  "points list[point] = []",
  "team map[str, pointer[node]] = {}",
  "found = find(m, 3)",
  "for item in points:",
  "    print(item)",
  "counter = 0",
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
  assert.deepEqual([...o.structs.keys()], ["point", "node"]);
  assert.deepEqual(o.structs.get("node")!.fields, [
    { name: "value", type: "i64" }, { name: "site", type: "point" },
    { name: "next", type: "pointer[node]" }, { name: "children", type: "list[node]" },
  ]);
  assert.deepEqual(o.functions.get("find"), {
    name: "find", params: [{ name: "q", type: "pointer[node]" }, { name: "limit", type: "i64" }], returns: "pointer[node]",
  });
  assert.equal(o.variables.get("m")!.type, "pointer[node]");
  assert.equal(o.variables.get("team")!.type, "map[str, pointer[node]]");
  assert.equal(o.variables.get("item")!.kind, "loop");
  assert.ok(o.variables.has("counter"), "name btshkyl");
});

test("استنباط نوع التعبير قبل النقطة", async () => {
  const t = tables();
  const o = buildOutline(PROGRAM, t);
  const struct = (expr: string) => structOf(typeOfExpression(expr, o, t), o)?.name ?? null;
  assert.equal(struct("n"), "point");                       // من الإنشاء
  assert.equal(struct("m"), "node");                       // مؤشر إلى هيكل: فك تلقائي
  assert.equal(struct("m.next.next"), "node");
  assert.equal(struct("m.site"), "point");
  assert.equal(struct("deref(m)"), "node");
  assert.equal(struct("points[0]"), "point");
  assert.equal(struct('team["قائد"]'), "node");
  assert.equal(struct("m.children[2].site"), "point");
  assert.equal(struct("found"), "node");                     // من نوع إرجاع الدالة
  assert.equal(struct("item"), "point");                    // متغير حلقة على قائمة[نقطة]
  assert.equal(struct("q"), "node");                       // معامل
  assert.equal(struct("counter"), null);
  assert.equal(expressionBefore("print(points[1].site", t), "points[1].site");
  assert.equal(expressionBefore("x = deref(m)", t), "deref(m)");
  assert.equal(expressionBefore("a + b.c", t), "b.c");
});

test("موضع الإكمال", async () => {
  const t = tables();
  assert.equal(completionPlace("", t), "statement");
  assert.equal(completionPlace("    ", t), "statement");
  assert.equal(completionPlace("m ", t), "type");
  assert.equal(completionPlace("    field ", t), "type");
  assert.equal(completionPlace("m pointer[", t), "type");
  assert.equal(completionPlace("f map[str, ", t), "type");
  assert.equal(completionPlace("f map[str, pointer[", t), "type");
  assert.equal(completionPlace("func f(a ", t), "type");
  assert.equal(completionPlace("func f(a i64, b ", t), "type");
  assert.equal(completionPlace("func f(a i64) ", t), "type");
  assert.equal(completionPlace("func f(", t), "general");
  assert.equal(completionPlace("m.", t), "member");
  assert.equal(completionPlace("x = a +", t), "general");
  assert.equal(completionPlace("x = ", t), "general");
  assert.equal(completionPlace("table[", t), "general");
  assert.equal(completionPlace("print(x ", t), "general");
  for (const w of t.constWords) assert.equal(completionPlace(`${w} limit `, t), "type");
  for (const kw of t.info.keywords) {
    if (!kw.contextual && kw.word !== "_") assert.equal(completionPlace(`${kw.word} `, t), t.importWords.has(kw.word) ? "import" : "general", kw.word);
  }
});

test("في موضع النوع: الأنواع وأسماء هياكل الملف فقط", async () => {
  const t = tables();
  const expected = new Set([...t.info.types.map((x) => x.word), "point", "node"]);
  for (const line of ["jdyd_ m|", "    c list[|", "func f(a |", "func f(a i64) |", "f map[str, mw|"]) {
    const got = labels(await complete(line, true));
    assert.deepEqual(new Set(got), expected, line);
  }
  // لا يُفتح تلقائياً قبل كتابة حرف
  assert.equal(await complete("jdyd_ |", false), null);
});

test("بعد النقطة: حقول الهيكل أو ما يشير إليه المؤشر", async () => {
  assert.deepEqual(labels(await complete("print(n.|")), ["x", "y"]);
  assert.deepEqual(labels(await complete("m.|")), ["value", "site", "next", "children"]);
  assert.deepEqual(labels(await complete("m.next.si|")), ["value", "site", "next", "children"]);
  assert.deepEqual(labels(await complete("deref(m).|")), ["value", "site", "next", "children"]);
  assert.deepEqual(labels(await complete("points[0].|")), ["x", "y"]);
  assert.deepEqual(labels(await complete("x = m.site.|")), ["x", "y"]);
  // نوع غير معروف: حقول كل الهياكل بلا تكرار
  assert.deepEqual(labels(await complete("unknown.|")), ["x", "y", "value", "site", "next", "children"]);
  // العدد الكسري والدمج ليسا وصولاً إلى حقل
  assert.equal(await complete("x = 3.|"), null);
  assert.ok(labels(await complete("x = n +|", true)).includes(tables().info.builtins[0].name), "after + ikmal global no hqwl");
});

test("الإكمال العام: كل كلمات المجمّع وأسماء الملف", async () => {
  const t = tables();
  const got = new Set(labels(await complete("x = |", true)));
  for (const kw of t.info.keywords) if (kw.word !== "_") assert.ok(got.has(kw.word), kw.word);
  for (const c of t.info.compound_keywords) assert.ok(got.has(c.words), c.words);
  for (const x of t.info.types) assert.ok(got.has(x.word), x.word);
  for (const c of t.info.constants) assert.ok(got.has(c.word), c.word);
  for (const b of t.info.builtins) assert.ok(got.has(b.name), b.name);
  for (const name of ["point", "node", "find", "n", "m", "points", "team", "item", "counter", "q", "limit"]) assert.ok(got.has(name), name);
  // لا إكمال داخل نص أو تعليق
  assert.equal(await complete('x = "str a|', true), null);
  assert.equal(await complete("// تعليق ا|", true), null);
});

test("القوالب: في أول الجملة فقط، وكل قالب برنامج يقبله المجمّع", async () => {
  const t = tables();
  const snippets = snippetCompletions(t);
  assert.ok(snippets.length >= 5, "هيكل، داله، مؤشر، حلقة، حالات");
  const atStart = (await complete("hy|"))!.options.filter((o) => o.detail === "template").map((o) => o.label);
  assert.deepEqual(atStart, snippets.map((s) => s.label));
  assert.deepEqual((await complete("x = hy|"))!.options.filter((o) => o.detail === "template"), []);
  for (const s of snippets) {
    // نص القالب بعد ملء مواضعه بأسمائها المقترحة (كما يُعرض في وصفه) يجب أن يكون صيغة صالحة
    const body = String(s.info).split("\n").slice(1).map((line) => (line.trim() === "" ? "    print(1)" : line)).join("\n");
    const errors = check(body + "\n").diagnostics.filter((d) => d.phase !== "semantic" && d.severity === "error");
    assert.deepEqual(errors.map((d) => `${d.line}:${d.column} ${d.message}`), [], `${s.label}:\n${body}`);
  }
});

// قوالب 0.7.0 (من الكتاب المرجعي في مستودع المجمّع). لا تظهر إلا إن وصف المجمّع كلماتها كلها.
const V070 = ["enum", "errors", "func !", "iferr", "danger", "arena", "sort_by"];

/** القالب بعد ملء مواضعه بأسمائها المقترحة، كما يُكتب في الملف (الإزاحة 4 مسافات). */
const expanded = (s: { info?: unknown }) => String(s.info).split("\n").slice(1).join("\n");

test("قوالب 0.7.0: تظهر بنصوص الكتاب حين يصف المجمّع كلماتها، وتختفي بغياب أي كلمة", () => {
  const t = tables();
  // وصف لغة فيه كلمات 0.7.0 كلها (ما لا يصفه المجمّع المثبَّت يُضاف هنا)
  const keywords = new Map(t.keywords);
  for (const w of ["enum", "errors", "error", "iferr", "danger", "closure"]) {
    if (!keywords.has(w)) keywords.set(w, { word: w } as never);
  }
  const builtins = new Map(t.builtins);
  for (const w of ["alloc_raw", "arena", "reset", "sort_by"]) if (!builtins.has(w)) builtins.set(w, { name: w } as never);
  const types = new Map(t.types);
  if (!types.has("i32")) types.set("i32", "");
  const constants = new Map(t.constants);
  if (!constants.has("default")) constants.set("default", "");
  const full = snippetCompletions({ ...t, keywords, builtins, types, constants });
  const byLabel = new Map(full.map((s) => [s.label, expanded(s)]));
  // أسماء الأنواع كما يصفها المجمّع (عدد حتى 0.11، عدد64 منذ 0.12)، والتحويل من نص (عدد(…) ثم حلل(…, النوع))
  const { int } = commonTypes(t);
  const parse = `parse("42", ${int})`;
  assert.deepEqual(V070.filter((l) => !byLabel.has(l)), [], "قوالب ناقصة");
  // نصوص الكتاب: التعداد (12-enums)، الأخطاء و!ن و والا مع حالات (13-errors)، خطر (09-low-level)، الساحة مع خاتمه (08-memory)
  assert.equal(byLabel.get("enum"), "enum Color:\n    red\n    green");
  assert.equal(byLabel.get("errors"), "errors:\n    Invalid");
  assert.equal(byLabel.get("func !"), `func half(n ${int}) !${int}:\n    if n < 0:\n        return error.OutOfRange\n    return n / 2`);
  assert.equal(byLabel.get("iferr"), `result = ${parse} iferr e:\n    match e:\n        case error.InvalidFormat:\n            0\n        case _:\n            -1`);
  assert.equal(byLabel.get("danger"), "danger:\n    p = alloc_raw(i32, 4)\n    p[0] = 1\n    free(p)");
  assert.equal(byLabel.get("arena"), "scratch = arena(default)\nclosure reset(scratch)");
  assert.equal(byLabel.get("sort_by"), `func before(a ${int}, b ${int}) bool:\n    return a < b\nnumbers list[${int}] = [3, 1, 2]\nsort_by(numbers, before)`);
  // غياب كلمة واحدة يخفي قالبها وحده
  const noEnum = new Map(keywords);
  noEnum.delete("enum");
  const partial = snippetCompletions({ ...t, keywords: noEnum, builtins, types, constants }).map((s) => s.label);
  assert.ok(!partial.includes("enum") && partial.includes("errors"), partial.join(", "));
});

test("قوالب 0.7.0 على المجمّع المثبَّت: كل ما يظهر منها برنامج يقبله بلا خطأ واحد", () => {
  const shown = snippetCompletions(tables()).filter((s) => V070.includes(s.label));
  for (const s of shown) {
    const errors = check(expanded(s) + "\n").diagnostics.filter((d) => d.severity === "error");
    assert.deepEqual(errors.map((d) => `${d.line}:${d.column} ${d.message}`), [], `${s.label}:\n${expanded(s)}`);
  }
  // يُطبع ما ظهر وما اختفى ليُرى في سجل الاختبار (على 0.6.0 تختفي كلها: كلماتها جديدة)
  console.log(`القوالب الظاهرة مع المجمّع المثبَّت: ${shown.map((s) => s.label).join(", ") || "لا شيء"}`);
});

test("الإزاحة التلقائية: بعد كل سطر ينتهي بنقطتين", async () => {
  const comment = tables().info.comment;
  for (const line of ["struct point:", "func f(a i64) list[i64]:", "if x > 1:   // تعليق", "match hh:", "    case 'ا' or 'ب':", "else:", "for z in range(3):"]) {
    assert.equal(endsWithColon(line, comment), true, line);
  }
  for (const line of ['print("نص:")', "d = {1: 2}", "x = 1 // ملاحظة:", "q list[str]"]) {
    assert.equal(endsWithColon(line, comment), false, line);
  }
});

// ---------------------------------------------------------------- الوحدات (من ملفات القبول في المجمّع)

const MULTI = join(PROGRAMS, "multi");
const needsPrograms = { skip: !HAS_PROGRAMS };

/** الخدمتان كما تقدّمهما الخلفية، من المجمّع الحي في مجلد ملفات القبول. */
const services: ModuleServices = {
  moduleInfo: async (spec) => {
    const r = compiler(["--list-module", spec, "--json"], "", MULTI);
    return r.code === 0 ? (JSON.parse(r.stdout) as ModuleInfo) : null;
  },
  availableModules: async (): Promise<ModuleCandidate[]> =>
    (JSON.parse(compiler(["--list-modules", join(MULTI, "v17_libraries_project.me"), "--json"]).stdout) as { modules: ModuleCandidate[] }).modules,
};
const withModules = (program: string, lastLine: string, explicit = false) => complete(lastLine, explicit, program, services);

test("المخطط: أسطر الاستيراد بأسمائها، و«خاص» قبل تعريف", () => {
  const o = buildOutline('import library\nimport "tools/geometry.me" as h\nimport shape1 as sh\nprivate func helper(x i64) i64:\n    return x\nprivate const limit i64 = 9\nprivate = 5\n', tables());
  assert.deepEqual(o.imports, [
    { module: "library", spec: "library", quoted: false },
    { module: "h", spec: "tools/geometry.me", quoted: true },
    { module: "sh", spec: "shape1", quoted: false },
  ]);
  assert.ok(o.functions.has("helper"));
  // تصريح دالة خارجية يدخل المخطط كأي دالة
  const outer = tables().info.keywords.find((k) => k.role === "extern_declaration");
  if (outer) {
    const ffi = buildOutline(`${outer.word} "m" func sqrt(x float) float as "sqrt"\n`, tables());
    assert.deepEqual(ffi.functions.get("sqrt"), { name: "sqrt", params: [{ name: "x", type: "float" }], returns: "float" });
  }
  assert.equal(o.variables.get("limit")?.kind, "constant");
  // «خاص» اسماً لمتغير ما دامت سياقية (حتى 0.10)؛ ومنذ 0.11 محجوزة (E0433)، فلا متغير بها في المخطط
  const priv = tables().info.keywords.find((k) => k.role === "private_modifier");
  assert.equal(o.variables.get("private")?.kind, priv?.contextual === false ? undefined : "variable");
});

test("بعد «وحدة.»: أعضاؤها العلنية من --list-module، دون الخاص", needsPrograms, async () => {
  const members = labels(await withModules("import secrets\n", "x = secrets.|"));
  const info = (await services.moduleInfo("secrets"))!;
  const expected = [...info.functions, ...info.structs, ...info.constants].map((m) => m.name);
  assert.deepEqual(members.sort(), expected.sort());
  assert.ok(members.includes("public") && members.includes("public_limit"), String(members));
  for (const hidden of ["helper", "secret_limit", "inner"]) assert.equal(members.includes(hidden), false, hidden);
  // بالاسم البديل، وبالمسار المقتبس
  assert.deepEqual(labels(await withModules('import "tools/geometry.me" as h\n', "print(h.|")).sort(), ["area", "perimeter", "rect"].sort());
  assert.deepEqual(labels(await withModules('import "tools/geometry"\n', "m = geometry.ms|")).sort(), ["area", "perimeter", "rect"].sort());
  // وحدة لم تُستورد: لا أعضاء؛ ومتغير عادي بالاسم نفسه يبقى إكمال حقول
  assert.equal(await withModules("x = 1\n", "secrets.|"), null);
});

test("النوع المؤهَّل «وحدة.هيكل» في موضع النوع: هياكل الوحدة فقط", needsPrograms, async () => {
  const program = "import shape1\nimport shape2\n";
  assert.deepEqual(labels(await withModules(program, "b shape2.|")), ["point"]);
  assert.deepEqual(labels(await withModules(program, "points list[shape1.|")), ["point"]);
  assert.deepEqual(labels(await withModules(program, "func f(q shape1.|")), ["point"]);
  // في موضع النوع بلا نقطة: الأنواع، وهياكل الوحدات، وأسماء الوحدات نفسها
  const inType = labels(await withModules(program, "b |", true));
  for (const name of ["shape1", "shape2", "point", ...tables().info.types.map((t) => t.word)]) assert.ok(inType.includes(name), name);
  // خارج موضع النوع: دوال الوحدة أيضاً
  assert.ok(labels(await withModules(program, "x = shape1.|")).includes("total"));
});

test("حقول هيكل مستورد بعد النقطة، والأسماء المستوردة في الإكمال العام", needsPrograms, async () => {
  const program = 'import "tools/geometry"\nimport shape1\nm = rect(3, 4)\nn = shape1.point(1, 2)\nq list[shape1.point] = [n]\n';
  assert.deepEqual(labels(await withModules(program, "print(m.|")), ["width", "height"]);
  assert.deepEqual(labels(await withModules(program, "print(n.|")), ["x", "y"]);
  assert.deepEqual(labels(await withModules(program, "print(q[0].|")), ["x", "y"]);
  assert.deepEqual(labels(await withModules(program, "print(geometry.rect(1, 2).|")), ["width", "height"]);
  const general = labels(await withModules(program, "x = |", true));
  for (const name of ["geometry", "shape1", "area", "perimeter", "rect", "total"]) assert.ok(general.includes(name), name);
});

test("بعد كلمة الاستيراد: الوحدات المتاحة، بالاسم أو بالمسار المقتبس", needsPrograms, async () => {
  const t = tables();
  for (const imp of t.importWords) {
    assert.equal(completionPlace(`${imp} `, t), "import");
    const result = await withModules("", `${imp} |`, true);
    const listed = await services.availableModules();
    // ما يجده «استورد اسم»: القياسية، وما بجوار الملف، ومكتبات/ — دون المحجوب
    assert.deepEqual(result!.options.map((o) => o.label).sort(), listed.filter((m) => !m.shadowed).map((m) => m.name).sort());
    for (const name of ["library", "shared", ...listed.filter((m) => m.origin === "standard").map((m) => m.name)]) {
      assert.ok(result!.options.some((o) => o.label === name), name);
    }
    assert.ok(listed.some((m) => m.origin === "standard"), "المكتبة القياسية في القائمة");
    assert.equal(completionPlace(`x = ${imp} `, t), "general");
  }
  assert.equal(await complete("import |", true), null, "no2 khdmat: no aqtrah");
});

test("تصريح «خارجي»: أنواع تواقيعه في الإكمال داخل التوقيع فقط، وقالبه", async () => {
  const t = tables();
  const [extern] = [...t.externWords];
  assert.ok(extern && t.externTypes.size > 0, "extern_types من وصف اللغة");
  const onlyExtern = [...t.externTypes.keys()].filter((w) => !t.types.has(w));
  assert.ok(onlyExtern.length > 0);
  assert.equal(completionPlace(`${extern} "m" func sqrt(x `, t), "type");
  assert.equal(completionPlace(`${extern} func sqrt(x float) `, t), "type");
  const inside = labels(await complete(`${extern} "m" func sqrt(x |`, true, ""));
  for (const w of onlyExtern) assert.ok(inside.includes(w), w);
  for (const w of t.info.types.map((x) => x.word)) assert.ok(inside.includes(w), w);
  // خارج توقيع «خارجي» أنواعه الخاصة أسماء عادية: لا تُقترح نوعاً
  const outside = labels(await complete("func sqrt(x |", true, ""));
  for (const w of onlyExtern) assert.equal(outside.includes(w), false, w);
  assert.ok(snippetCompletions(t).some((s) => s.label === extern), "qalb extern");
});

test("القوالب بأسماء المجمّع الحالي: كل قالب بعد ملء مواضعه بلا خطأ لفظي ولا نحوي", () => {
  const t = tables();
  const snippets = resolvedSnippets(t);
  assert.ok(snippets.length >= 8, `qwalb: ${snippets.map((s) => s.label)}`);
  for (const s of snippets) {
    // #{نص} يُملأ بنصه، والموضع الفارغ (جسم الكتلة) بجملة، و\t إزاحة بوحدة المجمّع
    const source = s.template.replace(/#\{\}/g, "print(1)").replace(/#\{([^}]*)\}/g, "$1").replace(/\t/g, " ".repeat(t.indentUnit)) + "\n";
    const wrong = check(source).diagnostics.filter((d) => d.phase === "lexical" || d.phase === "syntax");
    assert.deepEqual(wrong.map((d) => `${d.id ?? ""} ${d.message}`), [], `alqalb «${s.label}»:\n${source}`);
  }
});

test("المخطط: الدالة المعمَّمة (0.15) باسمها ومعاملاتها بعد معاملات النوع", () => {
  const o = buildOutline("func max[n](a n, b n) n:\n    return a\nfunc swap[n, m](a n, b m) m:\n    return b\n", tables());
  assert.deepEqual(o.functions.get("max"), { name: "max", params: [{ name: "a", type: "n" }, { name: "b", type: "n" }], returns: "n" });
  assert.deepEqual(o.functions.get("swap")?.params.map((p) => p.type), ["n", "m"]);
});

test("الإكمال بعد «تعداد.»: أعضاؤه بترتيبها، والحمولة في التفصيل (الاتحاد الموسوم)، والمعمَّم بوسائطه", async () => {
  const plain = "enum color:\n    red\n    green\n    blue = 7\n";
  assert.deepEqual(labels(await complete("x = color.|", false, plain)), ["red", "green", "blue"]);
  const tagged = "enum shape:\n    circle(nq f64)\n    rect(z f64, t f64)\n    empty\n";
  const shapes = (await complete("x = shape.|", false, tagged))!.options;
  assert.deepEqual(shapes.map((o) => [o.label, o.detail]), [["circle", "(nq f64)"], ["rect", "(z f64, t f64)"], ["empty", "member"]]);
  const generic = "enum result2[n]:\n    done(value n)\n    fail(code i64)\n";
  assert.deepEqual(labels(await complete("r = result2.|", false, generic)), ["done", "fail"]);
  assert.deepEqual(labels(await complete("r = result2[i64].|", false, generic)), ["done", "fail"]);
});

test("الإكمال بعد «ن.» لصف: حقوله من نوع إرجاع الدالة أو من نوع المتغير المكتوب", async () => {
  const fn = "func section(a i64, b i64) (outside i64, rest i64):\n    return (a / b, a % b)\nn = section(7, 2)\n";
  const fields = (await complete("print(n.|)", false, fn))!.options;
  assert.deepEqual(fields.map((o) => [o.label, o.detail]), [["outside", "i64"], ["rest", "i64"]]);
  const typed = "zz (x i64, y i64) = (3, 4)\n";
  assert.deepEqual(labels(await complete("print(zz.|)", false, typed)), ["x", "y"]);
  // ويقبل «!» قبل الصف (دالة قد تفشل) و«؟» بعده
  const fallible = "func f() !(a i64, b str):\n    return (1, \"س\")\nm (name str, age i64)? = nil\n";
  assert.deepEqual(buildOutline(fallible, tables()).functions.get("f")?.returns, "(a i64, b str)");
  assert.deepEqual(labels(await complete("print(m.|)", false, fallible)), ["name", "age"]);
});
