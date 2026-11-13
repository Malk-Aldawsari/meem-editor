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
      if (kw.kind === "logic") assert.equal(kindOf(`اذا ا ${w} ب:`, w), "LogicOperator", w);
      else assert.equal(kindOf(`${w} س`, w), "Keyword", w);
    }
  }
  for (const c of info.compound_keywords) {
    const first = c.words.split(" ").slice(0, 2).join(" ");
    assert.equal(tokenize(`${c.words}:`)[0].kind, "Keyword", c.words);
    assert.equal(tokenize(`${c.words}:`)[0].text, first, c.words);
  }
  for (const c of info.constants) assert.equal(kindOf(`س = ${c.word}`, c.word), "Constant", c.word);
  const constants = new Set(info.constants.map((c) => c.word));
  for (const t of info.types) {
    assert.equal(kindOf(`س ${t.word} = 0`, t.word), "Type", `نوع في تصريح: ${t.word}`);
    assert.equal(kindOf(`داله ف(ا ${t.word}) ${t.word}:`, t.word), "Type", `نوع معامل: ${t.word}`);
    // خارج موضع النوع: اسم عادي، إلا النوع الذي هو كلمة محجوزة أيضاً (خطأ منذ 0.7.0: قيمة خطأ.اسم)
    const reserved = info.keywords.some((k) => k.word === t.word && !k.contextual);
    if (!constants.has(t.word)) assert.equal(kindOf(`اطبع(${t.word})`, t.word), reserved ? "Keyword" : "Variable", `خارج موضع النوع: ${t.word}`);
  }
  for (const b of info.builtins) {
    for (const n of [b.name, ...b.aliases]) assert.equal(kindOf(`س = ${n}(1)`, n), "Builtin", n);
  }
  for (const op of info.operators) {
    if (tables().keywords.has(op.symbol)) continue;
    assert.equal(kindOf(`ا ${op.symbol} ب`, op.symbol), "Operator", op.symbol);
  }
  for (const p of info.punctuation) assert.ok(tokenize(`ا ${p} ب`).some((t) => t.text === p && t.kind === "Punctuation"), p);
});

test("المعامل المنطقي في أول الجملة اسم عادي كما يعدّه المجمّع", () => {
  assert.deepEqual(only("و قاموس[نص] = {}", "Variable", "Type", "LogicOperator"), ["و:Variable", "قاموس:Type", "نص:Type"]);
  assert.deepEqual(only("س = ا و ب", "LogicOperator"), ["و:LogicOperator"]);
});

test("الكلمة السياقية مفتاحية في صيغتها ومتغير خارجها", () => {
  for (const w of tables().globalWords) {
    assert.equal(kindOf(`    ${w} عداد, اخر`, w), "Keyword");
    // سياقية (حتى 0.10): خارج صيغتها اسم عادي؛ ومنذ 0.11 محجوزة: كلمة مفتاحية في كل موضع (والمجمّع يرفضها اسماً: E0433)
    assert.equal(kindOf(`${w} = 2024`, w), tables().keywords.get(w)?.contextual ? "Variable" : "Keyword");
  }
});

test("الأعداد الصحيحة والكسرية والهندية، والعامل المهجور .. (ما دام المجمّع يعلنه) ليس جزءاً من العدد", () => {
  assert.deepEqual(kinds("س = 25 + 1.75 + ٤٢ + ۷"), [
    "س:Variable", "=:Operator", "25:Number", "+:Operator", "1.75:Number", "+:Operator", "٤٢:Number", "+:Operator", "۷:Number",
  ]);
  // «..» مهجور وسيُحذف من اللغة: حين يكفّ المجمّع عن إعلانه بين عوامله يسقط هذا الفحص وحده
  if (!tables().info.operators.some((o) => o.symbol === "..")) return;
  assert.deepEqual(kinds('ج = 1 .. 2.."ن"'), [
    "ج:Variable", "=:Operator", "1:Number", "..:Operator", "2:Number", "..:Operator", '"ن"', ].map((k) => (k === '"ن"' ? '"ن":String' : k)));
});

test("النصوص ورموز الهروب والرموز والتعليقات", () => {
  assert.deepEqual(kinds('اطبع("ا\\nب") # تعليق "داخله"'), [
    "اطبع:Builtin", "(:Punctuation", '"ا:String', "\\n:Escape", 'ب":String', "):Punctuation", '# تعليق "داخله":Comment',
  ]);
  assert.equal(kindOf("ح = 'م'", "'م'"), "Character");
  assert.equal(kindOf("ح = '\\''", "'\\''"), "Character");
  assert.equal(kindOf('س = "فيه # ليس تعليقاً"', "#"), undefined);
});

test("حقل الهيكل: الاسم حقل والنوع نوع", () => {
  const src = [
    "هيكل لاعب:",
    "    اسم نص",
    "    صحه عدد = 100",
    "    موقع نقطة = نقطة(0, 0)",
    "    اغراض قائمة[نص] = []",
    "    # تعليق بين الحقول",
    "",
    "    محتوى عدد",
    "    جديد منطقي = صواب",
    "بعده = 1",
  ].join("\n");
  const toks = tokenize(src);
  const at = (line: number) => toks.filter((t) => t.line === line).map((t) => `${t.text}:${t.kind}`);
  assert.deepEqual(at(1), ["هيكل:Keyword", "لاعب:Definition", "::Punctuation"]);
  assert.deepEqual(at(2), ["اسم:Field", "نص:Type"]);
  assert.deepEqual(at(3), ["صحه:Field", "عدد:Type", "=:Operator", "100:Number"]);
  assert.deepEqual(at(4).slice(0, 4), ["موقع:Field", "نقطة:Type", "=:Operator", "نقطة:Call"]);
  assert.deepEqual(at(5).slice(0, 5), ["اغراض:Field", "قائمة:Type", "[:Punctuation", "نص:Type", "]:Punctuation"]);
  // أسماء المدمجات كحقول تبقى حقولاً
  assert.deepEqual(at(8), ["محتوى:Field", "عدد:Type"]);
  assert.deepEqual(at(9), ["جديد:Field", "منطقي:Type", "=:Operator", "صواب:Constant"]);
  assert.deepEqual(at(10), ["بعده:Variable", "=:Operator", "1:Number"]);
});

test("الصيغة القديمة لحقول الهيكل (بلا أنواع) تُلوَّن حقولاً", () => {
  const src = "هيكل شخص:\n    اسم\n    طول = 1.5\nا = شخص(1)";
  assert.deepEqual(only(src, "Field"), ["اسم:Field", "طول:Field"]);
});

test("هيكل داخل دالة: جسمه ينتهي بالعودة إلى إزاحة الدالة", () => {
  const src = "داله صانع(ق عدد) عدد:\n    هيكل زوج:\n        ا عدد\n        ب عدد = 2\n    ز = زوج(ق)\n    ارجع ز.ا + ز.ب";
  const toks = tokenize(src);
  assert.deepEqual(toks.filter((t) => t.line === 3).map((t) => t.kind), ["Field", "Type"]);
  assert.deepEqual(toks.filter((t) => t.line === 5).map((t) => t.kind).slice(0, 3), ["Variable", "Operator", "Call"]);
});

test("تصريح المتغير بنوعه: الأقواس المربعة للأنواع لا للفهرسة", () => {
  assert.deepEqual(kinds("م مؤشر[عدد] = جديد(42)"), [
    "م:Variable", "مؤشر:Type", "[:Punctuation", "عدد:Type", "]:Punctuation", "=:Operator",
    "جديد:Builtin", "(:Punctuation", "42:Number", "):Punctuation",
  ]);
  assert.deepEqual(kinds("ق قائمة[نص]"), ["ق:Variable", "قائمة:Type", "[:Punctuation", "نص:Type", "]:Punctuation"]);
  assert.deepEqual(kinds("ج مصفوفة[عدد, 4] = [1, 2, 3, 4]").slice(0, 7), [
    "ج:Variable", "مصفوفة:Type", "[:Punctuation", "عدد:Type", ",:Punctuation", "4:Number", "]:Punctuation",
  ]);
  assert.deepEqual(only("ش قائمة[قائمة[عدد]] = []", "Type"), ["قائمة:Type", "قائمة:Type", "عدد:Type"]);
  assert.deepEqual(only("ف قاموس[نص, مؤشر[لاعب]] = {}", "Type"), ["قاموس:Type", "نص:Type", "مؤشر:Type", "لاعب:Type"]);
  assert.deepEqual(only("ثابت ايام قائمة[نص] = []", "Keyword", "Variable", "Type"), [
    "ثابت:Keyword", "ايام:Variable", "قائمة:Type", "نص:Type",
  ]);
});

test("الفهرسة العادية ليست نوعاً", () => {
  assert.deepEqual(only("جدول[0] = عدد[1] + قائمة[ف]", "Type"), []);
  assert.deepEqual(only("اطبع(اسم[ف])", "Type"), []);
  // الصيغة القديمة للمصفوفة: فهرسة لا نوع
  assert.deepEqual(only("م[3] = [1, 2, 3]", "Type"), []);
});

test("اسم هيكل معرَّف في الملف يُلوَّن نوعاً في موضع النوع", () => {
  const src = "هيكل نقطة:\n    س عدد\nز نقطة = نقطة(3, 4)\nنقاط قائمة[نقطة] = []\nداله حرّك(ن نقطة, بمقدار عدد) نقطة:\n    ارجع ن";
  const toks = tokenize(src).filter((t) => t.text === "نقطة").map((t) => `${t.line}:${t.kind}`);
  assert.deepEqual(toks, ["1:Definition", "3:Type", "3:Call", "4:Type", "5:Type", "5:Type"]);
});

test("تعريف الدالة: المعاملات وأنواعها ونوع الإرجاع", () => {
  assert.deepEqual(kinds("داله ابحث(ق مؤشر[قائمه], قيمة عدد) مؤشر[عقدة]:"), [
    "داله:Keyword", "ابحث:Definition", "(:Punctuation",
    "ق:Variable", "مؤشر:Type", "[:Punctuation", "قائمه:Type", "]:Punctuation", ",:Punctuation",
    "قيمة:Variable", "عدد:Type", "):Punctuation",
    "مؤشر:Type", "[:Punctuation", "عقدة:Type", "]:Punctuation", "::Punctuation",
  ]);
  assert.deepEqual(kinds("داله زد() فراغ:"), [
    "داله:Keyword", "زد:Definition", "(:Punctuation", "):Punctuation", "فراغ:Type", "::Punctuation",
  ]);
  assert.deepEqual(kinds("داله ف(ا, ب):"), [
    "داله:Keyword", "ف:Definition", "(:Punctuation", "ا:Variable", ",:Punctuation", "ب:Variable", "):Punctuation", "::Punctuation",
  ]);
  // دالة يعرّفها المستخدم باسم مدمجة: اسمها تعريف
  assert.equal(kindOf("داله حرر(س عدد) عدد:", "حرر"), "Definition");
});

test("الإنشاء بالأسماء: ما قبل = اسم حقل لا متغير ولا إسناد", () => {
  assert.deepEqual(kinds('ل = لاعب(اسم = "علي", صحه = 80)'), [
    "ل:Variable", "=:Operator", "لاعب:Call", "(:Punctuation",
    "اسم:Field", "=:Operator", '"علي":String', ",:Punctuation",
    "صحه:Field", "=:Operator", "80:Number", "):Punctuation",
  ]);
  assert.deepEqual(only('د = لاعب("هدى", موقع = نقطة(4, 5), صحه = 60)', "Field"), ["موقع:Field", "صحه:Field"]);
  assert.deepEqual(only("ه = نقطة(ص = 2, س = 1)", "Field", "Variable"), ["ه:Variable", "ص:Field", "س:Field"]);
  // المقارنة داخل الأقواس ليست إنشاء بالأسماء
  assert.deepEqual(only("اطبع(س == 1, ص)", "Field"), []);
  assert.deepEqual(only("اذا (س == 1):", "Field"), []);
});

test("محتوى(م) موضع إسناد، والنقطة تفتح حقلاً", () => {
  assert.deepEqual(kinds("محتوى(م) = 7"), [
    "محتوى:Builtin", "(:Punctuation", "م:Variable", "):Punctuation", "=:Operator", "7:Number",
  ]);
  assert.deepEqual(kinds("محتوى(م).س += 1"), [
    "محتوى:Builtin", "(:Punctuation", "م:Variable", "):Punctuation", ".:Punctuation", "س:Field", "+=:Operator", "1:Number",
  ]);
  assert.deepEqual(kinds("ع.التالي.قيمة"), ["ع:Variable", ".:Punctuation", "التالي:Field", ".:Punctuation", "قيمة:Field"]);
  // حقل باسم مدمجة أو كلمة: يبقى حقلاً بعد النقطة
  assert.deepEqual(only("اطبع(ص.محتوى, م.جديد, نقاط[1].ص)", "Field"), ["محتوى:Field", "جديد:Field", "ص:Field"]);
});

test("جملة في سطر الشرط نفسه، وأسماء بتشكيل", () => {
  assert.deepEqual(only('اذا س > 1: ص عدد = 2', "Variable", "Type"), ["س:Variable", "ص:Variable", "عدد:Type"]);
  assert.deepEqual(kinds("عدّل()"), ["عدّل:Call", "(:Punctuation", "):Punctuation"]);
  assert.equal(kindOf("داله حرّك(ن نقطة) نقطة:", "حرّك"), "Definition");
});

test("رمز لا تعرفه اللغة يُعلَّم غير صالح", () => {
  assert.equal(kindOf("س = 1 ؛", "؛"), "Invalid");
  assert.equal(tokenize("س = 1 + 2").some((t) => t.kind === "Invalid"), false);
});

test("الاستيراد: الكلمة والوحدة والاسم البديل، وبالمسار المقتبس", () => {
  assert.deepEqual(kinds("استورد مكتبه"), ["استورد:Keyword", "مكتبه:Module"]);
  assert.deepEqual(kinds("استورد مكتبه باسم م"), ["استورد:Keyword", "مكتبه:Module", "باسم:Keyword", "م:Module"]);
  assert.deepEqual(kinds('استورد "ادوات/هندسة.م" باسم ه  # تعليق'), [
    "استورد:Keyword", '"ادوات/هندسة.م":String', "باسم:Keyword", "ه:Module", "# تعليق:Comment",
  ]);
});

test("اسم الوحدة قبل النقطة له فئته، وعضوها دالة أو قيمة أو نوع بحسب موضعه", () => {
  const src = [
    "استورد شكل1",
    'استورد "ادوات/هندسة"',
    "استورد مكتبه باسم م",
    "ا = شكل1.نقطة(1, 2)",
    "ب شكل1.نقطة = شكل1.نقطة(1, 2)",
    "نقاط قائمة[شكل1.نقطة] = [ا]",
    "داله اول_س(ق قائمة[شكل1.نقطة]) هندسة.مستطيل:",
    "    ارجع م.مربع(ق[0].س) + م.حد",
    "اطبع(ا.س, مكتبه.مربع(2))",
  ].join("\n");
  const toks = tokenize(src);
  const at = (line: number) => toks.filter((t) => t.line === line).map((t) => `${t.text}:${t.kind}`);
  assert.deepEqual(at(4), ["ا:Variable", "=:Operator", "شكل1:Module", ".:Punctuation", "نقطة:Call", "(:Punctuation", "1:Number", ",:Punctuation", "2:Number", "):Punctuation"]);
  assert.deepEqual(at(5).slice(0, 8), ["ب:Variable", "شكل1:Module", ".:Punctuation", "نقطة:Type", "=:Operator", "شكل1:Module", ".:Punctuation", "نقطة:Call"]);
  assert.deepEqual(at(6).slice(0, 7), ["نقاط:Variable", "قائمة:Type", "[:Punctuation", "شكل1:Module", ".:Punctuation", "نقطة:Type", "]:Punctuation"]);
  assert.deepEqual(at(7).slice(-4), ["هندسة:Module", ".:Punctuation", "مستطيل:Type", "::Punctuation"]);
  assert.deepEqual(at(8), [
    "ارجع:Keyword", "م:Module", ".:Punctuation", "مربع:Call", "(:Punctuation", "ق:Variable", "[:Punctuation", "0:Number",
    "]:Punctuation", ".:Punctuation", "س:Field", "):Punctuation", "+:Operator", "م:Module", ".:Punctuation", "حد:Variable",
  ]);
  // «مكتبه» استُبدل بالاسم البديل «م»، فليست وحدة هنا؛ و«ا» متغير عادي حقله حقل
  assert.deepEqual(at(9).slice(2, 5), ["ا:Variable", ".:Punctuation", "س:Field"]);
  assert.equal(at(9).includes("مكتبه:Module"), false);
  // نوع مؤهَّل بوحدة غير مستوردة: الصيغة نفسها (والمجمّع يخطّئها)
  assert.deepEqual(kinds("ه شكل3.نقطة = اصل()").slice(0, 4), ["ه:Variable", "شكل3:Module", ".:Punctuation", "نقطة:Type"]);
  // بلا استيراد: الاسم قبل النقطة متغير عادي
  assert.deepEqual(kinds("اطبع(شكل1.نقطة)").slice(2, 5), ["شكل1:Variable", ".:Punctuation", "نقطة:Field"]);
});

test("الكلمات السياقية: مفتاحية في صيغتها فقط، واسم عادي في غيرها", () => {
  const t = tables();
  assert.ok(t.importWords.size >= 1 && t.aliasWords.size >= 1 && t.modifierWords.size >= 1 && t.globalWords.size >= 1, "أدوار كلمات التصريح");
  // الأدوار من حقل role في وصف المجمّع، وكل كلمة سياقية عنده لها دور يعرفه المحرر
  for (const kw of t.info.keywords) {
    assert.ok(kw.role, `كلمة بلا دور: ${kw.word}`);
    const known = [t.aliasWords, t.modifierWords, t.globalWords, t.enumWords, t.errorSetWords, t.cStructWords, t.packedWords, t.uncheckedWords, t.noDefaultWords];
    if (kw.contextual) assert.ok(known.some((set) => set.has(kw.word)), `سياقية بدور لا يعرفه المحرر: ${kw.word} (${kw.role})`);
  }
  for (const imp of t.importWords) {
    for (const alias of t.aliasWords) {
      assert.deepEqual(kinds(`${imp} مكتبه ${alias} م`).map((k) => k.split(":")[1]), ["Keyword", "Module", "Keyword", "Module"]);
      assert.equal(kindOf(`${alias} = 5`, alias), "Variable");
      assert.equal(kindOf(`اطبع(${alias})`, alias), "Variable");
      assert.equal(kindOf(`س = ${alias} + 1`, alias), "Variable");
    }
  }
  for (const priv of t.modifierWords) {
    for (const def of [...t.definitionWords, ...t.constWords]) assert.equal(kindOf(`${priv} ${def} اسم`, priv), "Keyword", `${priv} ${def}`);
    assert.deepEqual(kinds(`${priv} داله مساعدة(س عدد) عدد:`).slice(0, 3), [`${priv}:Keyword`, "داله:Keyword", "مساعدة:Definition"]);
    assert.deepEqual(kinds(`${priv} ثابت حد عدد = 9`).slice(0, 4), [`${priv}:Keyword`, "ثابت:Keyword", "حد:Variable", "عدد:Type"]);
    // سياقية (حتى 0.10): «خاص س = 1» يقرؤها المجمّع تصريحاً، متغير اسمه «خاص» من النوع «س». ومنذ 0.11 محجوزة: كلمة
    // مفتاحية في كل موضع (والمجمّع يرفضها اسماً: E0433)
    if (t.keywords.get(priv)?.contextual) {
      assert.deepEqual(kinds(`${priv} س = 1`), [`${priv}:Variable`, "س:Type", "=:Operator", "1:Number"]);
      assert.deepEqual(kinds(`${priv} = 5`), [`${priv}:Variable`, "=:Operator", "5:Number"]);
      assert.equal(kindOf(`    ارجع ${priv}`, priv), "Variable");
    } else {
      for (const line of [`${priv} س = 1`, `${priv} = 5`, `    ارجع ${priv}`]) assert.equal(kindOf(line, priv), "Keyword", line);
    }
  }
  // هيكل خاص: جسمه حقول كأي هيكل
  const body = tokenize("خاص هيكل داخلي:\n    ق عدد").filter((x) => x.line === 2).map((x) => x.kind);
  assert.deepEqual(body, ["Field", "Type"]);
});

test("تصريح دالة خارجية: كلمة تعريف قبل كلمة تعريف، و«باسم» قبل نص", () => {
  // الصيغة من وصف المجمّع نفسه إن وُجدت (كلمة تعريف في مثالها كلمة تعريف أخرى)
  const t = tables();
  const outer = t.info.keywords.find((k) => k.role === "extern_declaration")!;
  assert.ok(outer && !outer.contextual, "خارجي كلمة محجوزة بدورها من عقد الأدوات");
  // أنواع تواقيع «خارجي» أنواع داخل التوقيع، وأسماء عادية خارجه؛ و«مؤشر_خام» نوع لغة
  // (كلمة واحدة: «نص؟» منذ 0.11 رمزان، فـ«؟» من حروف الفصل)
  const single = (w: string) => ![...w].some((c) => t.info.identifier_stop_chars.includes(c));
  const externOnly = [...t.externTypes.keys()].find((w) => !t.types.has(w) && single(w))!;
  assert.deepEqual(kinds(`${outer.word} داله ف(س ${externOnly}) ${externOnly}`).filter((k) => k.startsWith(externOnly)), [`${externOnly}:Type`, `${externOnly}:Type`]);
  assert.equal(kindOf(`اطبع(${externOnly})`, externOnly), "Variable");
  assert.equal(kindOf(`اطبع(${outer.word})`, outer.word), "Keyword", "محجوزة: لا تصلح اسماً");
  assert.ok(t.types.has("مؤشر_خام") === t.info.types.some((x) => x.word === "مؤشر_خام"));
  const alias = [...t.aliasWords][0];
  assert.deepEqual(kinds(`${outer.word} "m" داله جذر(س كسر) كسر ${alias} "sqrt"`), [
    `${outer.word}:Keyword`, '"m":String', "داله:Keyword", "جذر:Definition", "(:Punctuation", "س:Variable", "كسر:Type",
    "):Punctuation", "كسر:Type", `${alias}:Keyword`, '"sqrt":String',
  ]);
  assert.deepEqual(kinds(`${outer.word} داله اطلق(م مؤشر[عدد]) فراغ ${alias} "free"`).slice(0, 3), [`${outer.word}:Keyword`, "داله:Keyword", "اطلق:Definition"]);
  // السطر التالي ليس جسم هيكل
  assert.deepEqual(kinds(`${outer.word} داله ا(س عدد) عدد ${alias} "abs"\n    ذاكرة عدد = 1`).slice(-4), ["ذاكرة:Variable", "عدد:Type", "=:Operator", "1:Number"]);
});
