// الانتقال إلى التعريف داخل الملف (F12 وCtrl+نقر): الدوال والهياكل والتعدادات والمتغيرات، بنطاق الدالة والملف.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { definitionAt, indexDefinitions, resolveAt } from "../src/language/definition";
import { commonTypes } from "../src/language/info";
import { HAS_PROGRAMS, PROGRAMS, tables } from "./helpers";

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
