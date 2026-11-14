// الانتقال إلى التعريف داخل الملف (F12 وCtrl+نقر): الدوال والهياكل والتعدادات والمتغيرات، بنطاق الدالة والملف.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { definitionAt, indexDefinitions, renameAt, resolveAt } from "../src/language/definition";
import { commonTypes } from "../src/language/info";
import { HAS_PROGRAMS, PROGRAMS, compiler, tables } from "./helpers";

/** أخطاء فحص المجمّع لنص الملف في مجلده (فيُحل استيراده كما هو)، بأولها. */
function errorsOf(source: string, file: string) {
  const r = JSON.parse(compiler(["--check", "--json", "--stdin", basename(file)], source, dirname(file)).stdout);
  const errors = (r.diagnostics ?? []).filter((d: { severity: string }) => d.severity === "error");
  return { count: errors.length, first: errors[0] ? `${errors[0].id} ${errors[0].line}:${errors[0].column} ${errors[0].message}` : "" };
}

const { int, float } = commonTypes(tables());

const PROGRAM = [
  /* 1 */ "# برنامج للاختبار: كل اسم وموضع تعريفه",
  /* 2 */ "هيكل نقطة:",
  /* 3 */ `    س ${int}`,
  /* 4 */ `    ص ${int} = 0`,
  /* 5 */ "تعداد لون:",
  /* 6 */ "    احمر",
  /* 7 */ "    اخضر",
  /* 8 */ `ثابت حد ${int} = 10`,
  /* 9 */ "عداد = 0",
  /* 10 */ `داله بعد(ا نقطة, ب نقطة) ${int}:`,
  /* 11 */ "    عام عداد",
  /* 12 */ "    عداد = عداد + 1",
  /* 13 */ "    س = ا.س - ب.س",
  /* 14 */ "    لكل ع في مدى(حد):",
  /* 15 */ "        س = س + ع",
  /* 16 */ "    ارجع س",
  /* 17 */ "س = بعد(نقطة(1, 2), نقطة(س=3, ص=4))",
  /* 18 */ "ل لون = لون.احمر",
  /* 19 */ 'اطبع(س, " بعد ", عداد)  # بعد في تعليق',
  /* 20 */ `داله اخرى(س ${int}) ${int}:`,
  /* 21 */ "    ارجع س * حد",
  /* 22 */ "ا, ب = 1, 2",
  /* 23 */ "اطبع(ا + ب, اخرى(س))",
  "",
].join("\n");

/** التعريف عند الظهور رقم nth (من 1) للكلمة في السطر line: [سطر التعريف، نوعه، الكلمة عند موضعه] أو null. */
function go(line: number, word: string, nth = 1, text = PROGRAM) {
  const lines = text.split("\n");
  // الظهور كلمةً كاملة (لا «ا» داخل «اطبع»)
  const ident = new RegExp(tables().identChars);
  const whole = (at: number) => !ident.test(lines[line - 1][at - 1] ?? " ") && !ident.test(lines[line - 1][at + word.length] ?? " ");
  let col = -1;
  for (let i = 0; i < nth; i++) {
    do col = lines[line - 1].indexOf(word, col + 1);
    while (col >= 0 && !whole(col));
  }
  assert.ok(col >= 0, `«${word}» ليست في السطر ${line}`);
  const pos = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col + 1;
  const def = definitionAt(text, pos, tables());
  if (!def) return null;
  assert.equal(text.slice(def.from, def.to), def.name, "موضع التعريف يقع على الاسم نفسه");
  return [def.line, def.kind, def.name];
}

test("الدوال والهياكل والتعدادات: من الاستدعاء ومن موضع النوع إلى سطر التعريف", () => {
  assert.deepEqual(go(17, "بعد"), [10, "function", "بعد"]);
  assert.deepEqual(go(23, "اخرى"), [20, "function", "اخرى"]);
  assert.deepEqual(go(10, "نقطة"), [2, "struct", "نقطة"]);
  assert.deepEqual(go(17, "نقطة", 2), [2, "struct", "نقطة"]);
  assert.deepEqual(go(18, "لون"), [5, "enum", "لون"]);
  assert.deepEqual(go(18, "لون", 2), [5, "enum", "لون"]);
  // على اسم التعريف نفسه: يبقى مكانه
  assert.deepEqual(go(10, "بعد"), [10, "function", "بعد"]);
});

test("المتغيرات بنطاقها: المعامل، والمحلي بأول إسناد، و«عام»، ومتغير الحلقة، والثابت، والإسناد المتعدد", () => {
  assert.deepEqual(go(13, "ا"), [10, "parameter", "ا"]);
  assert.deepEqual(go(16, "س"), [13, "variable", "س"]);
  assert.deepEqual(go(15, "س", 2), [13, "variable", "س"]);
  assert.deepEqual(go(15, "ع"), [14, "loop", "ع"]);
  assert.deepEqual(go(14, "حد"), [8, "constant", "حد"]);
  assert.deepEqual(go(21, "حد"), [8, "constant", "حد"]);
  // «عام عداد» في الدالة: الإسناد فيها لا يعرّف محلياً
  assert.deepEqual(go(12, "عداد", 2), [9, "variable", "عداد"]);
  // س في مستوى الملف غير س المحلية في بعد، وغير معامل اخرى
  assert.deepEqual(go(19, "س"), [17, "variable", "س"]);
  assert.deepEqual(go(23, "س"), [17, "variable", "س"]);
  assert.deepEqual(go(21, "س"), [20, "parameter", "س"]);
  assert.deepEqual(go(23, "ا"), [22, "variable", "ا"]);
  assert.deepEqual(go(23, "ب"), [22, "variable", "ب"]);
});

test("بعد النقطة: حقل الهيكل من نوع ما قبلها، وعضو التعداد، والوسيط المسمّى حقلٌ في الهيكل", () => {
  assert.deepEqual(go(13, "س", 2), [3, "field", "س"], "ا.س: ا معامل من نوع نقطة");
  assert.deepEqual(go(13, "س", 3), [3, "field", "س"], "ب.س");
  assert.deepEqual(go(18, "احمر"), [6, "member", "احمر"]);
  assert.deepEqual(go(17, "س", 2), [3, "field", "س"], "نقطة(س=3)");
  assert.deepEqual(go(17, "ص"), [4, "field", "ص"], "نقطة(ص=4)");
  // في جسم الهيكل: اسم الحقل حقلٌ (لا المتغير س في الملف)
  assert.deepEqual(go(3, "س"), [3, "field", "س"]);
  assert.deepEqual(go(6, "احمر"), [6, "member", "احمر"]);
  // الاستدعاء الموحَّد (0.12):  ا.بعد(ب)  هو  بعد(ا, ب)؛ والحقل بالاسم نفسه يغلب
  const ufcs = "هيكل ن:\n    س كسر\n    مد كسر\nداله مد(ا ن) كسر:\n    ارجع ا.س\nداله س(ا ن) كسر:\n    ارجع 0.0\nا = ن(1.0, 2.0)\nاطبع(ا.مد(), ا.س())\n";
  const call = (word: string) => definitionAt(ufcs, ufcs.lastIndexOf(`${word}(`) + 1, tables());
  assert.deepEqual([call("مد")?.kind, call("مد")?.line], ["field", 3], "حقل باسم الدالة يغلب");
  assert.deepEqual([call("س")?.kind, call("س")?.line], ["field", 2]);
  const plain = "هيكل ن:\n    س كسر\nداله بعد(ا ن, ب ن) كسر:\n    ارجع ا.س - ب.س\nا = ن(1.0)\nاطبع(ا.بعد(ا))\n";
  const got = definitionAt(plain, plain.lastIndexOf("بعد(") + 1, tables());
  assert.deepEqual([got?.kind, got?.line], ["function", 3]);
  assert.equal(definitionAt(plain + "اطبع(ا.بعد)\n", (plain + "اطبع(ا.بعد)").lastIndexOf("بعد") + 1, tables()), null, "بلا استدعاء: ليس الدالة");
});

test("لا انتقال: النص، والتعليق، وكلمات اللغة والدوال المدمجة، والاسم غير المعرَّف، وما بعد نقطة لا يُعرف نوعه", () => {
  assert.equal(go(19, "بعد", 1), null, "في نص");
  assert.equal(go(19, "بعد", 2), null, "في تعليق");
  assert.equal(go(16, "ارجع"), null);
  assert.equal(go(19, "اطبع"), null);
  assert.equal(go(14, "مدى"), null);
  assert.equal(definitionAt("اطبع(غير_معرف)\n", 7, tables()), null);
  const unknownType = "س = مجهول()\nاطبع(س.ق)\n";
  assert.equal(definitionAt(unknownType, unknownType.indexOf("ق") + 1, tables()), null);
  // حقول الهيكل وأعضاء التعداد ليست متغيرات في الملف
  const index = indexDefinitions(PROGRAM, tables());
  assert.ok(!index.globals.has("احمر") && !index.globals.has("ص"), [...index.globals.keys()].join(" "));
});

test("ما يربطه «والا خ:» و«حاله عضو(حمولة):»، والدالة المعمَّمة ومعاملات نوعها، و«خاص»", () => {
  const program = [
    /* 1 */ `خاص داله اكبر[ن](ا ن, ب ن) ن:`,
    /* 2 */ "    اذا ا > ب:",
    /* 3 */ "        ارجع ا",
    /* 4 */ "    ارجع ب",
    /* 5 */ `داله قسمة(ا ${float}, ب ${float}) !${float}:`,
    /* 6 */ "    ارجع ا / ب",
    /* 7 */ "ناتج = قسمة(1.0, 0.0) والا خ:",
    /* 8 */ "    اطبع(خ)",
    /* 9 */ "اطبع(اكبر(1, 2), ناتج)",
    "",
  ].join("\n");
  assert.deepEqual(go(9, "اكبر", 1, program), [1, "function", "اكبر"]);
  assert.deepEqual(go(1, "ن", 2, program), [1, "parameter", "ن"]);
  assert.deepEqual(go(3, "ا", 1, program), [1, "parameter", "ا"]);
  assert.deepEqual(go(8, "خ", 1, program), [7, "binding", "خ"]);
  assert.deepEqual(go(9, "ناتج", 1, program), [7, "variable", "ناتج"]);
  // اتحاد موسوم (0.15): حمولة العضو في «حاله»
  const tagged = [
    /* 1 */ "تعداد شكل:",
    /* 2 */ `    دائرة(نق ${float})`,
    /* 3 */ "    فارغ",
    /* 4 */ `داله مساحة(ش شكل) ${float}:`,
    /* 5 */ "    حالات ش:",
    /* 6 */ "        حاله شكل.دائرة(نق):",
    /* 7 */ "            ارجع نق * نق",
    /* 8 */ "        حاله _:",
    /* 9 */ "            ارجع 0.0",
    "",
  ].join("\n");
  assert.deepEqual(go(7, "نق", 1, tagged), [6, "binding", "نق"]);
  assert.deepEqual(go(4, "شكل", 1, tagged), [1, "enum", "شكل"]);
  assert.deepEqual(go(6, "شكل", 1, tagged), [1, "enum", "شكل"]);
});

test("البرامج المرجعية: كل استدعاء لدالة معرَّفة في ملفه يصل إلى سطر تعريفها، وكل تعريف يقع على اسمه", { skip: !HAS_PROGRAMS }, () => {
  const t = tables();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".م")) files.push(join(dir, e.name));
    }
  };
  walk(PROGRAMS);
  let calls = 0;
  const wrong: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf-8");
    const index = indexDefinitions(text, t);
    for (const def of [...index.types.values(), ...index.globals.values()]) {
      if (text.slice(def.from, def.to) !== def.name) wrong.push(`${file}:${def.line} ${def.name}`);
    }
    for (const fn of [...index.types.values()].filter((d) => d.kind === "function")) {
      // استدعاءات الاسم خارج سطر تعريفه، في أول السطر أو بعد فراغ أو قوس أو فاصلة
      const call = new RegExp(`(^|[\\s(,=])${fn.name}\\(`, "gm");
      for (const m of text.matchAll(call)) {
        const at = m.index! + m[1].length;
        const line = text.slice(0, at).split("\n").length;
        const lineText = text.split("\n")[line - 1];
        if (line === fn.line || lineText.trimStart().startsWith(t.info.comment) || lineText.includes('"')) continue;
        calls++;
        const got = definitionAt(text, at + 1, t, index);
        // معامل أو محلي بالاسم نفسه يحجب الدالة: لا يُعد خطأ
        if (got && got.kind !== "function") continue;
        if (got?.line !== fn.line) wrong.push(`${file}:${line} ${fn.name} ← ${got?.line ?? "لا شيء"} لا ${fn.line}`);
      }
    }
  }
  assert.ok(calls >= 50, `استدعاءات فُحصت: ${calls}`);
  assert.deepEqual(wrong, []);
});

test("الوحدات المستوردة: اسم الوحدة.عضو، واسم الوحدة نفسه (وفي سطر الاستيراد)، والاسم البديل، والاسم غير المؤهَّل", () => {
  const program = [
    /* 1 */ "استورد مكتبه",
    /* 2 */ 'استورد "ادوات/نصوص" باسم ن',
    /* 3 */ "س = مكتبه.مربع(3)",
    /* 4 */ "ص = ن.قص(\"ا\")",
    /* 5 */ "ع = مربع(2)",
    /* 6 */ "اطبع(س + ع)",
    "",
  ].join("\n");
  const at = (line: number, word: string, nth = 1) => {
    const lines = program.split("\n");
    let col = -1;
    for (let i = 0; i < nth; i++) col = lines[line - 1].indexOf(word, col + 1);
    return resolveAt(program, lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col + 1, tables())?.resolution;
  };
  assert.deepEqual(at(3, "مربع"), { kind: "module", module: "مكتبه", spec: "مكتبه", member: "مربع" });
  assert.deepEqual(at(3, "مكتبه"), { kind: "module", module: "مكتبه", spec: "مكتبه", member: null }, "اسم الوحدة قبل النقطة: الوحدة");
  assert.deepEqual(at(1, "مكتبه"), { kind: "module", module: "مكتبه", spec: "مكتبه", member: null });
  assert.deepEqual(at(4, "قص"), { kind: "module", module: "ن", spec: "ادوات/نصوص", member: "قص" });
  assert.deepEqual(at(2, "ن", 2), { kind: "module", module: "ن", spec: "ادوات/نصوص", member: null }, "الاسم البديل بعد «باسم»");
  assert.deepEqual(at(2, "نصوص"), undefined, "اسم الملف بعد «باسم» ليس اسم الوحدة");
  const unqualified = at(5, "مربع");
  assert.equal(unqualified?.kind, "imported");
  assert.deepEqual(unqualified?.kind === "imported" && unqualified.imports.map((i) => i.spec), ["مكتبه", "ادوات/نصوص"]);
  // متغير في الملف يبقى في الملف
  assert.deepEqual(at(6, "س"), { kind: "here", def: { name: "س", kind: "variable", line: 3, from: program.indexOf("س ="), to: program.indexOf("س =") + 1 } });
  // متغير محلي باسم الوحدة يحجبها: ما بعد النقطة لا يُنسب إلى الوحدة
  const shadow = "استورد مكتبه\nمكتبه = 5\nاطبع(مكتبه.مربع)\n";
  assert.equal(resolveAt(shadow, shadow.lastIndexOf("مربع") + 1, tables()), null);
});

/** إعادة تسمية الكلمة عند الظهور nth في السطر line: النص الجديد، أو سبب الرفض. */
function rename(line: number, word: string, to: string, nth = 1, text = PROGRAM): string {
  const lines = text.split("\n");
  const ident = new RegExp(tables().identChars);
  let col = -1;
  for (let i = 0; i < nth; i++) {
    do col = lines[line - 1].indexOf(word, col + 1);
    while (col >= 0 && (ident.test(lines[line - 1][col - 1] ?? " ") || ident.test(lines[line - 1][col + word.length] ?? " ")));
  }
  const pos = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col + 1;
  const r = renameAt(text, pos, to, tables());
  if (!r.ok) return `رفض: ${r.reason}`;
  let out = text;
  for (const c of [...r.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

const linesOf = (text: string, ...n: number[]) => n.map((i) => text.split("\n")[i - 1]);

test("F2: المتغير المحلي يتغير في دالته وحدها، ولا يُمسّ متغير الملف ولا الحقل ولا النص ولا التعليق", () => {
  const out = rename(16, "س", "مسافة");
  assert.deepEqual(linesOf(out, 13, 15, 16), ["    مسافة = ا.س - ب.س", "        مسافة = مسافة + ع", "    ارجع مسافة"]);
  // س في مستوى الملف، وس الحقل، ووسيط س=3، ومعامل اخرى: كما هي
  assert.deepEqual(linesOf(out, 3, 17, 19, 20, 21), linesOf(PROGRAM, 3, 17, 19, 20, 21));
});

test("F2: الدالة والهيكل والتعداد ومتغير الملف و«عام» في كل مواضعها، والنص والتعليق كما هما", () => {
  let out = rename(10, "بعد", "المسافة");
  assert.deepEqual(linesOf(out, 10, 17, 19), [
    `داله المسافة(ا نقطة, ب نقطة) ${int}:`, "س = المسافة(نقطة(1, 2), نقطة(س=3, ص=4))", 'اطبع(س, " بعد ", عداد)  # بعد في تعليق',
  ]);
  out = rename(2, "نقطة", "موقع");
  assert.equal(out.split("نقطة").length - 1, 0 + (PROGRAM.match(/"[^"]*نقطة[^"]*"|#.*نقطة/g)?.length ?? 0));
  assert.deepEqual(linesOf(out, 2, 10), ["هيكل موقع:", `داله بعد(ا موقع, ب موقع) ${int}:`]);
  out = rename(18, "لون", "صبغة");
  assert.deepEqual(linesOf(out, 5, 18), ["تعداد صبغة:", "ل صبغة = صبغة.احمر"]);
  out = rename(9, "عداد", "عدد_المرات");
  assert.deepEqual(linesOf(out, 9, 11, 12, 19), [
    "عدد_المرات = 0", "    عام عدد_المرات", "    عدد_المرات = عدد_المرات + 1", 'اطبع(س, " بعد ", عدد_المرات)  # بعد في تعليق',
  ]);
  // المعامل: في توقيع دالته وجسمها وحدهما
  out = rename(21, "س", "قيمة");
  assert.deepEqual(linesOf(out, 20, 21, 23), [`داله اخرى(قيمة ${int}) ${int}:`, "    ارجع قيمة * حد", "اطبع(ا + ب, اخرى(س))"]);
});

test("F2: يُرفض الاسم المستعمل، وكلمة اللغة، والاسم غير الصالح، والحقل وعضو التعداد، وما لا تعريف له", () => {
  assert.match(rename(16, "س", "ع"), /^رفض: الاسم «ع» مستعمل/);
  assert.match(rename(9, "عداد", "بعد"), /^رفض: الاسم «بعد» مستعمل/);
  assert.match(rename(9, "عداد", "اذا"), /^رفض: .*كلمات اللغة/);
  assert.match(rename(9, "عداد", "اطبع"), /^رفض: .*كلمات اللغة/);
  assert.match(rename(9, "عداد", "1عداد"), /^رفض: .*ليس اسماً صالحاً/);
  assert.match(rename(9, "عداد", "عد اد"), /^رفض: .*ليس اسماً صالحاً/);
  assert.match(rename(18, "احمر", "قرمزي"), /^رفض: .*عضو في تعداد/);
  assert.match(rename(19, "اطبع", "اكتب"), /^رفض: لا رمز/);
  // اسم يظهر في الكود بلا تعريف (خطأ مطبعي مثلاً) مستعمل كذلك: الإعادة كانت ستربطه بالرمز
  assert.match(rename(1, "س", "غير_معرف", 1, "س = 1\nاطبع(غير_معرف)\n"), /^رفض: الاسم «غير_معرف» مستعمل/);
  // اسم يظهر في نص أو تعليق فقط: ليس مستعملاً
  assert.equal(rename(1, "س", "ناتج", 1, 'س = 1\nاطبع("ناتج", س)  # ناتج\n'), 'ناتج = 1\nاطبع("ناتج", ناتج)  # ناتج\n');
  // الاسم نفسه: لا تغيير
  assert.equal(rename(9, "عداد", "عداد"), PROGRAM);
});

test("F2 على حقل: في جسم الهيكل، وبعد النقطة من نوعه، وفي الوسائط المسمّاة لإنشائه، لا حقلَ هيكل آخر ولا متغيراً بالاسم نفسه", () => {
  const program = [
    /* 1 */ "هيكل نقطة:",
    /* 2 */ `    س ${int}`,
    /* 3 */ `    ص ${int} = 0`,
    /* 4 */ "هيكل حجم:",
    /* 5 */ `    س ${int}`,
    /* 6 */ `داله طول(ن نقطة) ${int}:`,
    /* 7 */ "    ارجع ن.س + ن.ص",
    /* 8 */ "ا = نقطة(س=1, ص=2)",
    /* 9 */ "ح = حجم(س=5)",
    /* 10 */ "س = 3",
    /* 11 */ "نقاط قائمة[نقطة] = [ا]",
    /* 12 */ 'اطبع(ا.س, ح.س, نقاط[0].س, س, "ا.س")  # ا.س',
    "",
  ].join("\n");
  for (const [line, nth] of [[2, 1], [7, 1], [8, 1], [12, 1]] as const) {
    const out = rename(line, "س", "سين", nth, program);
    assert.deepEqual(linesOf(out, 2, 5, 7, 8, 9, 10, 12), [
      `    سين ${int}`, `    س ${int}`, "    ارجع ن.سين + ن.ص", "ا = نقطة(سين=1, ص=2)", "ح = حجم(س=5)", "س = 3",
      'اطبع(ا.سين, ح.س, نقاط[0].سين, س, "ا.س")  # ا.س',
    ], `من السطر ${line}`);
  }
  // حقل الهيكل الآخر وحده
  const other = rename(9, "س", "عرض", 1, program);
  assert.deepEqual(linesOf(other, 2, 5, 9, 12), [`    س ${int}`, `    عرض ${int}`, "ح = حجم(عرض=5)", 'اطبع(ا.س, ح.عرض, نقاط[0].س, س, "ا.س")  # ا.س']);
  // هيكل معمَّم يُنشأ بوسائط نوع صريحة
  const generic = `هيكل زوج[ن]:\n    اول ن\n    ثان ن\nز = زوج[${int}](اول=1, ثان=2)\nاطبع(ز.اول)\n`;
  assert.equal(rename(2, "اول", "بداية", 1, generic), `هيكل زوج[ن]:\n    بداية ن\n    ثان ن\nز = زوج[${int}](بداية=1, ثان=2)\nاطبع(ز.بداية)\n`);
});

test("F2 على حقل يُرفض: حقل بالاسم نفسه في الهيكل، واسم يُستعمل بعد نقطة أو لدالة، ونقطة لا يُعرف نوع ما قبلها", () => {
  const program = `هيكل نقطة:\n    س ${int}\n    ص ${int}\nداله مد(ن نقطة) ${int}:\n    ارجع ن.س\nا = نقطة(1, 2)\nاطبع(ا.س, مجهول().س)\n`;
  assert.match(rename(2, "س", "ص", 1, program), /^رفض: في الهيكل «نقطة» حقل باسم «ص»/);
  assert.match(rename(2, "س", "مد", 1, program), /^رفض: الاسم «مد» مستعمل بعد نقطة أو اسمٌ لدالة/);
  assert.match(rename(2, "س", "سين", 1, program), /^رفض: لا يُعرف نوع ما قبل «\.س» في السطر 7/);
  // بلا الاستعمال المجهول: تنجح
  const known = program.replace("مجهول().س", "ا.ص");
  assert.match(rename(2, "س", "سين", 1, known), /ارجع ن\.سين\n/);
  // عضو التعداد ما زال لا يُعاد تسميته
  assert.match(rename(18, "احمر", "قرمزي"), /^رفض: .*عضو في تعداد/);
  // هيكل من وحدة أخرى بالاسم نفسه: وسيطه المسمّى ليس حقل الهيكل المحلي
  const module = "استورد شكل\nهيكل نقطة:\n    س عدد\nا = نقطة(س=1)\nب = شكل.نقطة(س=2)\n";
  assert.equal(rename(3, "س", "سين", 1, module), "استورد شكل\nهيكل نقطة:\n    سين عدد\nا = نقطة(سين=1)\nب = شكل.نقطة(س=2)\n");
});

test("F2 على حقول البرامج المرجعية: إعادة تسمية كل حقل يمكن ثم الفحص بلا أخطاء جديدة، وما يُرفض سببه نقطة مجهولة النوع", { skip: !HAS_PROGRAMS }, () => {
  const t = tables();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".م") && !/خطأ|اخطاء/.test(join(dir, e.name))) files.push(join(dir, e.name));
    }
  };
  walk(PROGRAMS);
  let renamed = 0;
  let refused = 0;
  const broken: string[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf-8");
    const index = indexDefinitions(text, t);
    const fields = [...index.members.entries()].filter(([owner]) => index.types.get(owner)?.kind === "struct").flatMap(([, f]) => [...f.values()]);
    if (fields.length === 0 || errorsOf(text, file).count > 0) continue;
    for (const field of fields.slice(0, 3)) {
      const r = renameAt(text, field.from + 1, `${field.name}_جديد`, t);
      if (!r.ok) {
        if (!/لا يُعرف نوع ما قبل/.test(r.reason)) broken.push(`${file}: ${field.name}: ${r.reason}`);
        refused++;
        continue;
      }
      let out = text;
      for (const c of [...r.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
      const after = errorsOf(out, file);
      renamed++;
      if (after.count > 0) broken.push(`${file}: ${field.name} ← ${after.first}`);
    }
  }
  assert.ok(renamed >= 10, `حقول أعيدت تسميتها: ${renamed}، ورُفض ${refused}`);
  assert.deepEqual(broken, []);
});

test("F2 على البرامج المرجعية: إعادة تسمية كل دالة في ملفها تُبقي الملف يُفحص بلا أخطاء جديدة", { skip: !HAS_PROGRAMS }, () => {
  const t = tables();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".م") && !/خطأ|اخطاء/.test(join(dir, e.name))) files.push(join(dir, e.name));
    }
  };
  walk(PROGRAMS);
  let renamed = 0;
  const broken: string[] = [];
  for (const file of files.slice(0, 400)) {
    const text = readFileSync(file, "utf-8");
    if (errorsOf(text, file).count > 0) continue;
    const index = indexDefinitions(text, t);
    const fn = [...index.types.values()].find((d) => d.kind === "function");
    if (!fn) continue;
    const r = renameAt(text, fn.from + 1, `${fn.name}_جديد`, t);
    if (!r.ok) {
      broken.push(`${file}: ${r.reason}`);
      continue;
    }
    let out = text;
    for (const c of [...r.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
    const after = errorsOf(out, file);
    renamed++;
    if (after.count > 0) broken.push(`${file}: ${fn.name} ← ${after.first}`);
  }
  assert.ok(renamed >= 20, `ملفات أعيدت فيها تسمية دالة: ${renamed}`);
  assert.deepEqual(broken, []);
});
