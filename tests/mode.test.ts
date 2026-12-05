import assert from "node:assert/strict";
import { test } from "node:test";
import { kindOf, kinds, tables, tokenize } from "./helpers";

const only = (source: string, ...wanted: string[]) =>
  tokenize(source).filter((t) => wanted.includes(t.kind)).map((t) => `${t.text}:${t.kind}`);

test("كل كلمة يعيدها المجمّع تُلوَّن بفئتها", () => {
  const { info } = tables();
  for (const kw of info.keywords) {
    for (const w of [kw.word, ...kw.aliases]) {
      if (kw.contextual) continue;        // سياقية: تُختبر في صيغتها أدناه
      if (kw.kind === "logic") assert.equal(kindOf(`if a ${w} b:`, w), "LogicOperator", w);
      else assert.equal(kindOf(`${w} x`, w), "Keyword", w);
    }
  }
  for (const c of info.compound_keywords) {
    const first = c.words.split(" ").slice(0, 2).join(" ");
    assert.equal(tokenize(`${c.words}:`)[0].kind, "Keyword", c.words);
    assert.equal(tokenize(`${c.words}:`)[0].text, first, c.words);
  }
  for (const c of info.constants) assert.equal(kindOf(`x = ${c.word}`, c.word), "Constant", c.word);
  const constants = new Set(info.constants.map((c) => c.word));
  for (const t of info.types) {
    assert.equal(kindOf(`x ${t.word} = 0`, t.word), "Type", `kind in declaration: ${t.word}`);
    assert.equal(kindOf(`func f(a ${t.word}) ${t.word}:`, t.word), "Type", `kind param: ${t.word}`);
    // خارج موضع النوع: اسم عادي، إلا النوع الذي هو كلمة محجوزة أيضاً (خطأ منذ 0.7.0: قيمة خطأ.اسم)
    const reserved = info.keywords.some((k) => k.word === t.word && !k.contextual);
    if (!constants.has(t.word)) assert.equal(kindOf(`print(${t.word})`, t.word), reserved ? "Keyword" : "Variable", `outside pos type: ${t.word}`);
  }
  for (const b of info.builtins) {
    for (const n of [b.name, ...b.aliases]) assert.equal(kindOf(`x = ${n}(1)`, n), "Builtin", n);
  }
  for (const op of info.operators) {
    if (tables().keywords.has(op.symbol)) continue;
    assert.equal(kindOf(`a ${op.symbol} b`, op.symbol), "Operator", op.symbol);
  }
  for (const p of info.punctuation) assert.ok(tokenize(`a ${p} b`).some((t) => t.text === p && t.kind === "Punctuation"), p);
});

test("المعامل المنطقي في أول الجملة اسم عادي كما يعدّه المجمّع", () => {
  assert.deepEqual(only("and map[str] = {}", "Variable", "Type", "LogicOperator"), ["and:Variable", "map:Type", "str:Type"]);
  assert.deepEqual(only("x = a and b", "LogicOperator"), ["and:LogicOperator"]);
});

test("الكلمة السياقية مفتاحية في صيغتها ومتغير خارجها", () => {
  for (const w of tables().globalWords) {
    assert.equal(kindOf(`    ${w} counter, last`, w), "Keyword");
    // سياقية (حتى 0.10): خارج صيغتها اسم عادي؛ ومنذ 0.11 محجوزة: كلمة مفتاحية في كل موضع (والمجمّع يرفضها اسماً: E0433)
    assert.equal(kindOf(`${w} = 2024`, w), tables().keywords.get(w)?.contextual ? "Variable" : "Keyword");
  }
});

test("الأعداد الصحيحة والكسرية والهندية، والعامل المهجور .. (ما دام المجمّع يعلنه) ليس جزءاً من العدد", () => {
  assert.deepEqual(kinds("x = 25 + 1.75 + 42 + 7"), [
    "x:Variable", "=:Operator", "25:Number", "+:Operator", "1.75:Number", "+:Operator", "42:Number", "+:Operator", "7:Number",
  ]);
  // «..» مهجور وسيُحذف من اللغة: حين يكفّ المجمّع عن إعلانه بين عوامله يسقط هذا الفحص وحده
  if (!tables().info.operators.some((o) => o.symbol === "..")) return;
  assert.deepEqual(kinds('c = 1 .. 2.."ن"'), [
    "c:Variable", "=:Operator", "1:Number", "..:Operator", "2:Number", "..:Operator", '"ن"', ].map((k) => (k === '"ن"' ? '"ن":String' : k)));
});

test("النصوص ورموز الهروب والرموز والتعليقات", () => {
  assert.deepEqual(kinds('print("ا\\nب") // تعليق "داخله"'), [
    "print:Builtin", "(:Punctuation", '"ا:String', "\\n:Escape", 'ب":String', "):Punctuation", '// تعليق "داخله":Comment',
  ]);
  assert.equal(kindOf("hh = 'م'", "'م'"), "Character");
  assert.equal(kindOf("hh = '\\''", "'\\''"), "Character");
  assert.equal(kindOf('x = "فيه # ليس تعليقاً"', "#"), undefined);
});

test("حقل الهيكل: الاسم حقل والنوع نوع", () => {
  const src = [
    "struct player:",
    "    name str",
    "    health i64 = 100",
    "    site point = point(0, 0)",
    "    goods list[str] = []",
    "    // تعليق بين الحقول",
    "",
    "    deref count",
    "    new bool = true",
    "badh = 1",
  ].join("\n");
  const toks = tokenize(src);
  const at = (line: number) => toks.filter((t) => t.line === line).map((t) => `${t.text}:${t.kind}`);
  assert.deepEqual(at(1), ["struct:Keyword", "player:Definition", "::Punctuation"]);
  assert.deepEqual(at(2), ["name:Field", "str:Type"]);
  assert.deepEqual(at(3), ["health:Field", "i64:Type", "=:Operator", "100:Number"]);
  assert.deepEqual(at(4).slice(0, 4), ["site:Field", "point:Type", "=:Operator", "point:Call"]);
  assert.deepEqual(at(5).slice(0, 5), ["goods:Field", "list:Type", "[:Punctuation", "str:Type", "]:Punctuation"]);
  // أسماء المدمجات كحقول تبقى حقولاً
  assert.deepEqual(at(8), ["deref:Field", "count:Type"]);
  assert.deepEqual(at(9), ["new:Field", "bool:Type", "=:Operator", "true:Constant"]);
  assert.deepEqual(at(10), ["badh:Variable", "=:Operator", "1:Number"]);
});

test("الصيغة القديمة لحقول الهيكل (بلا أنواع) تُلوَّن حقولاً", () => {
  const src = "struct person:\n    name\n    len = 1.5\na = person(1)";
  assert.deepEqual(only(src, "Field"), ["name:Field", "len:Field"]);
});

test("هيكل داخل دالة: جسمه ينتهي بالعودة إلى إزاحة الدالة", () => {
  const src = "func maker(q count) count:\n    struct pair:\n        a count\n        b count = 2\n    zz = pair(q)\n    return zz.a + zz.b";
  const toks = tokenize(src);
  assert.deepEqual(toks.filter((t) => t.line === 3).map((t) => t.kind), ["Field", "Type"]);
  assert.deepEqual(toks.filter((t) => t.line === 5).map((t) => t.kind).slice(0, 3), ["Variable", "Operator", "Call"]);
});

test("تصريح المتغير بنوعه: الأقواس المربعة للأنواع لا للفهرسة", () => {
  assert.deepEqual(kinds("m pointer[count] = new(42)"), [
    "m:Variable", "pointer:Type", "[:Punctuation", "count:Type", "]:Punctuation", "=:Operator",
    "new:Builtin", "(:Punctuation", "42:Number", "):Punctuation",
  ]);
  assert.deepEqual(kinds("q list[str]"), ["q:Variable", "list:Type", "[:Punctuation", "str:Type", "]:Punctuation"]);
  assert.deepEqual(kinds("c array[count, 4] = [1, 2, 3, 4]").slice(0, 7), [
    "c:Variable", "array:Type", "[:Punctuation", "count:Type", ",:Punctuation", "4:Number", "]:Punctuation",
  ]);
  assert.deepEqual(only("sh list[list[count]] = []", "Type"), ["list:Type", "list:Type", "count:Type"]);
  assert.deepEqual(only("f map[str, pointer[player]] = {}", "Type"), ["map:Type", "str:Type", "pointer:Type", "player:Type"]);
  assert.deepEqual(only("const days list[str] = []", "Keyword", "Variable", "Type"), [
    "const:Keyword", "days:Variable", "list:Type", "str:Type",
  ]);
});

test("الفهرسة العادية ليست نوعاً", () => {
  assert.deepEqual(only("table[0] = count[1] + list[f]", "Type"), []);
  assert.deepEqual(only("print(name[f])", "Type"), []);
  // الصيغة القديمة للمصفوفة: فهرسة لا نوع
  assert.deepEqual(only("m[3] = [1, 2, 3]", "Type"), []);
});

test("اسم هيكل معرَّف في الملف يُلوَّن نوعاً في موضع النوع", () => {
  const src = "struct point:\n    x count\nzz point = point(3, 4)\npoints list[point] = []\nfunc move(n point, by count) point:\n    return n";
  const toks = tokenize(src).filter((t) => t.text === "point").map((t) => `${t.line}:${t.kind}`);
  assert.deepEqual(toks, ["1:Definition", "3:Type", "3:Call", "4:Type", "5:Type", "5:Type"]);
});

test("تعريف الدالة: المعاملات وأنواعها ونوع الإرجاع", () => {
  assert.deepEqual(kinds("func find(q pointer[list], value count) pointer[node]:"), [
    "func:Keyword", "find:Definition", "(:Punctuation",
    "q:Variable", "pointer:Type", "[:Punctuation", "list:Type", "]:Punctuation", ",:Punctuation",
    "value:Variable", "count:Type", "):Punctuation",
    "pointer:Type", "[:Punctuation", "node:Type", "]:Punctuation", "::Punctuation",
  ]);
  assert.deepEqual(kinds("func inc() void:"), [
    "func:Keyword", "inc:Definition", "(:Punctuation", "):Punctuation", "void:Type", "::Punctuation",
  ]);
  assert.deepEqual(kinds("func f(a, b):"), [
    "func:Keyword", "f:Definition", "(:Punctuation", "a:Variable", ",:Punctuation", "b:Variable", "):Punctuation", "::Punctuation",
  ]);
  // دالة يعرّفها المستخدم باسم مدمجة: اسمها تعريف
  assert.equal(kindOf("func free(x count) count:", "free"), "Definition");
});

test("الإنشاء بالأسماء: ما قبل = اسم حقل لا متغير ولا إسناد", () => {
  assert.deepEqual(kinds('l = player(name = "علي", health = 80)'), [
    "l:Variable", "=:Operator", "player:Call", "(:Punctuation",
    "name:Field", "=:Operator", '"علي":String', ",:Punctuation",
    "health:Field", "=:Operator", "80:Number", "):Punctuation",
  ]);
  assert.deepEqual(only('d = player("هدى", site = point(4, 5), health = 60)', "Field"), ["site:Field", "health:Field"]);
  assert.deepEqual(only("h = point(y = 2, x = 1)", "Field", "Variable"), ["h:Variable", "y:Field", "x:Field"]);
  // المقارنة داخل الأقواس ليست إنشاء بالأسماء
  assert.deepEqual(only("print(x == 1, y)", "Field"), []);
  assert.deepEqual(only("if (x == 1):", "Field"), []);
});

test("محتوى(م) موضع إسناد، والنقطة تفتح حقلاً", () => {
  assert.deepEqual(kinds("deref(m) = 7"), [
    "deref:Builtin", "(:Punctuation", "m:Variable", "):Punctuation", "=:Operator", "7:Number",
  ]);
  assert.deepEqual(kinds("deref(m).x += 1"), [
    "deref:Builtin", "(:Punctuation", "m:Variable", "):Punctuation", ".:Punctuation", "x:Field", "+=:Operator", "1:Number",
  ]);
  assert.deepEqual(kinds("z.next.value"), ["z:Variable", ".:Punctuation", "next:Field", ".:Punctuation", "value:Field"]);
  // حقل باسم مدمجة أو كلمة: يبقى حقلاً بعد النقطة
  assert.deepEqual(only("print(y.deref, m.new, points[1].y)", "Field"), ["deref:Field", "new:Field", "y:Field"]);
});

test("جملة في سطر الشرط نفسه، وأسماء بتشكيل", () => {
  assert.deepEqual(only('if x > 1: y count = 2', "Variable", "Type"), ["x:Variable", "y:Variable", "count:Type"]);
  assert.deepEqual(kinds("update()"), ["update:Call", "(:Punctuation", "):Punctuation"]);
  assert.equal(kindOf("func move(n point) point:", "move"), "Definition");
});

test("رمز لا تعرفه اللغة يُعلَّم غير صالح", () => {
  assert.equal(kindOf("x = 1 ;", ";"), "Invalid");
  assert.equal(tokenize("x = 1 + 2").some((t) => t.kind === "Invalid"), false);
});

test("الاستيراد: الكلمة والوحدة والاسم البديل، وبالمسار المقتبس", () => {
  assert.deepEqual(kinds("import library"), ["import:Keyword", "library:Module"]);
  assert.deepEqual(kinds("import library as m"), ["import:Keyword", "library:Module", "as:Keyword", "m:Module"]);
  assert.deepEqual(kinds('import "ادوات/هندسة.me" as h  // تعليق'), [
    "import:Keyword", '"ادوات/هندسة.me":String', "as:Keyword", "h:Module", "// تعليق:Comment",
  ]);
});

test("اسم الوحدة قبل النقطة له فئته، وعضوها دالة أو قيمة أو نوع بحسب موضعه", () => {
  const src = [
    "import shape1",
    'import "ادوات/هندسة"',
    "import library as m",
    "a = shape1.point(1, 2)",
    "b shape1.point = shape1.point(1, 2)",
    "points list[shape1.point] = [a]",
    "func first_x(q list[shape1.point]) geometry.rect:",
    "    return m.square(q[0].x) + m.limit",
    "print(a.x, library.square(2))",
  ].join("\n");
  const toks = tokenize(src);
  const at = (line: number) => toks.filter((t) => t.line === line).map((t) => `${t.text}:${t.kind}`);
  assert.deepEqual(at(4), ["a:Variable", "=:Operator", "shape1:Module", ".:Punctuation", "point:Call", "(:Punctuation", "1:Number", ",:Punctuation", "2:Number", "):Punctuation"]);
  assert.deepEqual(at(5).slice(0, 8), ["b:Variable", "shape1:Module", ".:Punctuation", "point:Type", "=:Operator", "shape1:Module", ".:Punctuation", "point:Call"]);
  assert.deepEqual(at(6).slice(0, 7), ["points:Variable", "list:Type", "[:Punctuation", "shape1:Module", ".:Punctuation", "point:Type", "]:Punctuation"]);
  assert.deepEqual(at(7).slice(-4), ["geometry:Module", ".:Punctuation", "rect:Type", "::Punctuation"]);
  assert.deepEqual(at(8), [
    "return:Keyword", "m:Module", ".:Punctuation", "square:Call", "(:Punctuation", "q:Variable", "[:Punctuation", "0:Number",
    "]:Punctuation", ".:Punctuation", "x:Field", "):Punctuation", "+:Operator", "m:Module", ".:Punctuation", "limit:Variable",
  ]);
  // «مكتبه» استُبدل بالاسم البديل «م»، فليست وحدة هنا؛ و«ا» متغير عادي حقله حقل
  assert.deepEqual(at(9).slice(2, 5), ["a:Variable", ".:Punctuation", "x:Field"]);
  assert.equal(at(9).includes("library:Module"), false);
  // نوع مؤهَّل بوحدة غير مستوردة: الصيغة نفسها (والمجمّع يخطّئها)
  assert.deepEqual(kinds("h shape3.point = parent()").slice(0, 4), ["h:Variable", "shape3:Module", ".:Punctuation", "point:Type"]);
  // بلا استيراد: الاسم قبل النقطة متغير عادي
  assert.deepEqual(kinds("print(shape1.point)").slice(2, 5), ["shape1:Variable", ".:Punctuation", "point:Field"]);
});

test("الكلمات السياقية: مفتاحية في صيغتها فقط، واسم عادي في غيرها", () => {
  const t = tables();
  assert.ok(t.importWords.size >= 1 && t.aliasWords.size >= 1 && t.modifierWords.size >= 1 && t.globalWords.size >= 1, "أدوار كلمات التصريح");
  // الأدوار من حقل role في وصف المجمّع، وكل كلمة سياقية عنده لها دور يعرفه المحرر
  for (const kw of t.info.keywords) {
    assert.ok(kw.role, `word no dwr: ${kw.word}`);
    const known = [t.aliasWords, t.modifierWords, t.globalWords, t.enumWords, t.errorSetWords, t.cStructWords, t.packedWords, t.uncheckedWords, t.noDefaultWords];
    if (kw.contextual) assert.ok(known.some((set) => set.has(kw.word)), `syaqya bdwr no2 yarfh freed: ${kw.word} (${kw.role})`);
  }
  for (const imp of t.importWords) {
    for (const alias of t.aliasWords) {
      assert.deepEqual(kinds(`${imp} library ${alias} m`).map((k) => k.split(":")[1]), ["Keyword", "Module", "Keyword", "Module"]);
      assert.equal(kindOf(`${alias} = 5`, alias), "Variable");
      assert.equal(kindOf(`print(${alias})`, alias), "Variable");
      assert.equal(kindOf(`x = ${alias} + 1`, alias), "Variable");
    }
  }
  for (const priv of t.modifierWords) {
    for (const def of [...t.definitionWords, ...t.constWords]) assert.equal(kindOf(`${priv} ${def} name`, priv), "Keyword", `${priv} ${def}`);
    assert.deepEqual(kinds(`${priv} func helper(x count) count:`).slice(0, 3), [`${priv}:Keyword`, "func:Keyword", "helper:Definition"]);
    assert.deepEqual(kinds(`${priv} const limit count = 9`).slice(0, 4), [`${priv}:Keyword`, "const:Keyword", "limit:Variable", "count:Type"]);
    // سياقية (حتى 0.10): «خاص س = 1» يقرؤها المجمّع تصريحاً، متغير اسمه «خاص» من النوع «س». ومنذ 0.11 محجوزة: كلمة
    // مفتاحية في كل موضع (والمجمّع يرفضها اسماً: E0433)
    if (t.keywords.get(priv)?.contextual) {
      assert.deepEqual(kinds(`${priv} x = 1`), [`${priv}:Variable`, "x:Type", "=:Operator", "1:Number"]);
      assert.deepEqual(kinds(`${priv} = 5`), [`${priv}:Variable`, "=:Operator", "5:Number"]);
      assert.equal(kindOf(`    return ${priv}`, priv), "Variable");
    } else {
      for (const line of [`${priv} x = 1`, `${priv} = 5`, `    return ${priv}`]) assert.equal(kindOf(line, priv), "Keyword", line);
    }
  }
  // هيكل خاص: جسمه حقول كأي هيكل
  const body = tokenize("private struct inner:\n    q count").filter((x) => x.line === 2).map((x) => x.kind);
  assert.deepEqual(body, ["Field", "Type"]);
});

test("تصريح دالة خارجية: كلمة تعريف قبل كلمة تعريف، و«باسم» قبل نص", () => {
  // الصيغة من وصف المجمّع نفسه إن وُجدت (كلمة تعريف في مثالها كلمة تعريف أخرى)
  const t = tables();
  const outer = t.info.keywords.find((k) => k.role === "extern_declaration")!;
  assert.ok(outer && !outer.contextual, "extern word reserved bdwrha from aqd aladwat");
  // أنواع تواقيع «خارجي» أنواع داخل التوقيع، وأسماء عادية خارجه؛ و«مؤشر_خام» نوع لغة
  // (كلمة واحدة: «نص؟» منذ 0.11 رمزان، فـ«؟» من حروف الفصل)
  const single = (w: string) => ![...w].some((c) => t.info.identifier_stop_chars.includes(c));
  const externOnly = [...t.externTypes.keys()].find((w) => !t.types.has(w) && single(w))!;
  assert.deepEqual(kinds(`${outer.word} func f(x ${externOnly}) ${externOnly}`).filter((k) => k.startsWith(externOnly)), [`${externOnly}:Type`, `${externOnly}:Type`]);
  assert.equal(kindOf(`print(${externOnly})`, externOnly), "Variable");
  assert.equal(kindOf(`print(${outer.word})`, outer.word), "Keyword", "reserved: no2 tslh asma");
  assert.ok(t.types.has("raw_pointer") === t.info.types.some((x) => x.word === "raw_pointer"));
  const alias = [...t.aliasWords][0];
  assert.deepEqual(kinds(`${outer.word} "m" func sqrt(x float) float ${alias} "sqrt"`), [
    `${outer.word}:Keyword`, '"m":String', "func:Keyword", "sqrt:Definition", "(:Punctuation", "x:Variable", "float:Type",
    "):Punctuation", "float:Type", `${alias}:Keyword`, '"sqrt":String',
  ]);
  assert.deepEqual(kinds(`${outer.word} func release(m pointer[count]) void ${alias} "free"`).slice(0, 3), [`${outer.word}:Keyword`, "func:Keyword", "release:Definition"]);
  // السطر التالي ليس جسم هيكل
  assert.deepEqual(kinds(`${outer.word} func a(x count) count ${alias} "abs"\n    memory count = 1`).slice(-4), ["memory:Variable", "count:Type", "=:Operator", "1:Number"]);
});
