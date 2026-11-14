// الانتقال إلى التعريف داخل الملف (F12 وCtrl+نقر): الدوال والهياكل والتعدادات والمتغيرات، بنطاق الدالة والملف.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { definitionAt, indexDefinitions } from "../src/language/definition";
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

test("لا انتقال: بعد نقطة، والوسيط المسمّى، والنص، والتعليق، وكلمات اللغة والدوال المدمجة، والاسم غير المعرَّف", () => {
  assert.equal(go(13, "س", 2), null, "ا.س حقل");
  assert.equal(go(18, "احمر"), null, "لون.احمر عضو تعداد");
  assert.equal(go(17, "س", 2), null, "س=3 وسيط مسمّى");
  assert.equal(go(19, "بعد", 1), null, "في نص");
  assert.equal(go(19, "بعد", 2), null, "في تعليق");
  assert.equal(go(16, "ارجع"), null);
  assert.equal(go(19, "اطبع"), null);
  assert.equal(go(14, "مدى"), null);
  assert.equal(definitionAt("اطبع(غير_معرف)\n", 7, tables()), null);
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
