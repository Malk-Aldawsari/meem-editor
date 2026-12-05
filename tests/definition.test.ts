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
  /* 1 */ "// برنامج للاختبار: كل اسم وموضع تعريفه",
  /* 2 */ "struct point:",
  /* 3 */ `    x ${int}`,
  /* 4 */ `    y ${int} = 0`,
  /* 5 */ "enum color:",
  /* 6 */ "    red",
  /* 7 */ "    green",
  /* 8 */ `const limit ${int} = 10`,
  /* 9 */ "counter = 0",
  /* 10 */ `func after(a point, b point) ${int}:`,
  /* 11 */ "    global counter",
  /* 12 */ "    counter = counter + 1",
  /* 13 */ "    x = a.x - b.x",
  /* 14 */ "    for z in range(limit):",
  /* 15 */ "        x = x + z",
  /* 16 */ "    return x",
  /* 17 */ "x = after(point(1, 2), point(x=3, y=4))",
  /* 18 */ "l color = color.red",
  /* 19 */ 'print(x, " بعد ", counter)  // بعد في تعليق',
  /* 20 */ `func other(x ${int}) ${int}:`,
  /* 21 */ "    return x * limit",
  /* 22 */ "a, b = 1, 2",
  /* 23 */ "print(a + b, other(x))",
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
  assert.deepEqual(go(17, "after"), [10, "function", "after"]);
  assert.deepEqual(go(23, "other"), [20, "function", "other"]);
  assert.deepEqual(go(10, "point"), [2, "struct", "point"]);
  assert.deepEqual(go(17, "point", 2), [2, "struct", "point"]);
  assert.deepEqual(go(18, "color"), [5, "enum", "color"]);
  assert.deepEqual(go(18, "color", 2), [5, "enum", "color"]);
  // على اسم التعريف نفسه: يبقى مكانه
  assert.deepEqual(go(10, "after"), [10, "function", "after"]);
});

test("المتغيرات بنطاقها: المعامل، والمحلي بأول إسناد، و«عام»، ومتغير الحلقة، والثابت، والإسناد المتعدد", () => {
  assert.deepEqual(go(13, "a"), [10, "parameter", "a"]);
  assert.deepEqual(go(16, "x"), [13, "variable", "x"]);
  assert.deepEqual(go(15, "x", 2), [13, "variable", "x"]);
  assert.deepEqual(go(15, "z"), [14, "loop", "z"]);
  assert.deepEqual(go(14, "limit"), [8, "constant", "limit"]);
  assert.deepEqual(go(21, "limit"), [8, "constant", "limit"]);
  // «عام عداد» في الدالة: الإسناد فيها لا يعرّف محلياً
  assert.deepEqual(go(12, "counter", 2), [9, "variable", "counter"]);
  // س في مستوى الملف غير س المحلية في بعد، وغير معامل اخرى
  assert.deepEqual(go(19, "x"), [17, "variable", "x"]);
  assert.deepEqual(go(23, "x"), [17, "variable", "x"]);
  assert.deepEqual(go(21, "x"), [20, "parameter", "x"]);
  assert.deepEqual(go(23, "a"), [22, "variable", "a"]);
  assert.deepEqual(go(23, "b"), [22, "variable", "b"]);
});

test("بعد النقطة: حقل الهيكل من نوع ما قبلها، وعضو التعداد، والوسيط المسمّى حقلٌ في الهيكل", () => {
  assert.deepEqual(go(13, "x", 2), [3, "field", "x"], "a.x: a param from kind point");
  assert.deepEqual(go(13, "x", 3), [3, "field", "x"], "b.x");
  assert.deepEqual(go(18, "red"), [6, "member", "red"]);
  assert.deepEqual(go(17, "x", 2), [3, "field", "x"], "point(x=3)");
  assert.deepEqual(go(17, "y"), [4, "field", "y"], "point(y=4)");
  // في جسم الهيكل: اسم الحقل حقلٌ (لا المتغير س في الملف)
  assert.deepEqual(go(3, "x"), [3, "field", "x"]);
  assert.deepEqual(go(6, "red"), [6, "member", "red"]);
  // الاستدعاء الموحَّد (0.12):  ا.بعد(ب)  هو  بعد(ا, ب)؛ والحقل بالاسم نفسه يغلب
  const ufcs = "struct n:\n    x float\n    md float\nfunc md(a n) float:\n    return a.x\nfunc x(a n) float:\n    return 0.0\na = n(1.0, 2.0)\nprint(a.md(), a.x())\n";
  const call = (word: string) => definitionAt(ufcs, ufcs.lastIndexOf(`${word}(`) + 1, tables());
  assert.deepEqual([call("md")?.kind, call("md")?.line], ["field", 3], "حقل باسم الدالة يغلب");
  assert.deepEqual([call("x")?.kind, call("x")?.line], ["field", 2]);
  const plain = "struct n:\n    x float\nfunc after(a n, b n) float:\n    return a.x - b.x\na = n(1.0)\nprint(a.after(a))\n";
  const got = definitionAt(plain, plain.lastIndexOf("after(") + 1, tables());
  assert.deepEqual([got?.kind, got?.line], ["function", 3]);
  assert.equal(definitionAt(plain + "print(a.after)\n", (plain + "print(a.after)").lastIndexOf("after") + 1, tables()), null, "no call: not fn");
});

test("لا انتقال: النص، والتعليق، وكلمات اللغة والدوال المدمجة، والاسم غير المعرَّف، وما بعد نقطة لا يُعرف نوعه", () => {
  assert.equal(go(19, "بعد", 1), null, "في نص");
  assert.equal(go(19, "بعد", 2), null, "في تعليق");
  assert.equal(go(16, "return"), null);
  assert.equal(go(19, "print"), null);
  assert.equal(go(14, "range"), null);
  assert.equal(definitionAt("print(not_defined)\n", 7, tables()), null);
  const unknownType = "x = unknown()\nprint(x.q)\n";
  assert.equal(definitionAt(unknownType, unknownType.indexOf("q") + 1, tables()), null);
  // حقول الهيكل وأعضاء التعداد ليست متغيرات في الملف
  const index = indexDefinitions(PROGRAM, tables());
  assert.ok(!index.globals.has("red") && !index.globals.has("y"), [...index.globals.keys()].join(" "));
});

test("ما يربطه «والا خ:» و«حاله عضو(حمولة):»، والدالة المعمَّمة ومعاملات نوعها، و«خاص»", () => {
  const program = [
    /* 1 */ `private func max[n](a n, b n) n:`,
    /* 2 */ "    if a > b:",
    /* 3 */ "        return a",
    /* 4 */ "    return b",
    /* 5 */ `func div(a ${float}, b ${float}) !${float}:`,
    /* 6 */ "    return a / b",
    /* 7 */ "result = div(1.0, 0.0) iferr e:",
    /* 8 */ "    print(e)",
    /* 9 */ "print(max(1, 2), result)",
    "",
  ].join("\n");
  assert.deepEqual(go(9, "max", 1, program), [1, "function", "max"]);
  assert.deepEqual(go(1, "n", 2, program), [1, "parameter", "n"]);
  assert.deepEqual(go(3, "a", 1, program), [1, "parameter", "a"]);
  assert.deepEqual(go(8, "e", 1, program), [7, "binding", "e"]);
  assert.deepEqual(go(9, "result", 1, program), [7, "variable", "result"]);
  // اتحاد موسوم (0.15): حمولة العضو في «حاله»
  const tagged = [
    /* 1 */ "enum shape:",
    /* 2 */ `    circle(nq ${float})`,
    /* 3 */ "    empty",
    /* 4 */ `func area(sh shape) ${float}:`,
    /* 5 */ "    match sh:",
    /* 6 */ "        case shape.circle(nq):",
    /* 7 */ "            return nq * nq",
    /* 8 */ "        case _:",
    /* 9 */ "            return 0.0",
    "",
  ].join("\n");
  assert.deepEqual(go(7, "nq", 1, tagged), [6, "binding", "nq"]);
  assert.deepEqual(go(4, "shape", 1, tagged), [1, "enum", "shape"]);
  assert.deepEqual(go(6, "shape", 1, tagged), [1, "enum", "shape"]);
});

test("البرامج المرجعية: كل استدعاء لدالة معرَّفة في ملفه يصل إلى سطر تعريفها، وكل تعريف يقع على اسمه", { skip: !HAS_PROGRAMS }, () => {
  const t = tables();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".me")) files.push(join(dir, e.name));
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
        if (got?.line !== fn.line) wrong.push(`${file}:${line} ${fn.name} ← ${got?.line ?? "لا شيء"} no2 ${fn.line}`);
      }
    }
  }
  assert.ok(calls >= 50, `astdaaaat fhst: ${calls}`);
  assert.deepEqual(wrong, []);
});

test("الوحدات المستوردة: اسم الوحدة.عضو، واسم الوحدة نفسه (وفي سطر الاستيراد)، والاسم البديل، والاسم غير المؤهَّل", () => {
  const program = [
    /* 1 */ "import library",
    /* 2 */ 'import "tools/texts" as n',
    /* 3 */ "x = library.square(3)",
    /* 4 */ "y = n.substr(\"ا\")",
    /* 5 */ "z = square(2)",
    /* 6 */ "print(x + z)",
    "",
  ].join("\n");
  const at = (line: number, word: string, nth = 1) => {
    const lines = program.split("\n");
    let col = -1;
    for (let i = 0; i < nth; i++) col = lines[line - 1].indexOf(word, col + 1);
    return resolveAt(program, lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col + 1, tables())?.resolution;
  };
  assert.deepEqual(at(3, "square"), { kind: "module", module: "library", spec: "library", member: "square" });
  assert.deepEqual(at(3, "library"), { kind: "module", module: "library", spec: "library", member: null }, "name module before point2: module");
  assert.deepEqual(at(1, "library"), { kind: "module", module: "library", spec: "library", member: null });
  assert.deepEqual(at(4, "substr"), { kind: "module", module: "n", spec: "tools/texts", member: "substr" });
  assert.deepEqual(at(2, "n"), { kind: "module", module: "n", spec: "tools/texts", member: null }, "الاسم البديل بعد «باسم»");
  assert.deepEqual(at(2, "texts"), undefined, "اسم الملف بعد «باسم» ليس اسم الوحدة");
  const unqualified = at(5, "square");
  assert.equal(unqualified?.kind, "imported");
  assert.deepEqual(unqualified?.kind === "imported" && unqualified.imports.map((i) => i.spec), ["library", "tools/texts"]);
  // متغير في الملف يبقى في الملف
  assert.deepEqual(at(6, "x"), { kind: "here", def: { name: "x", kind: "variable", line: 3, from: program.indexOf("x ="), to: program.indexOf("x =") + 1 } });
  // متغير محلي باسم الوحدة يحجبها: ما بعد النقطة لا يُنسب إلى الوحدة
  const shadow = "import library\nlibrary = 5\nprint(library.square)\n";
  assert.equal(resolveAt(shadow, shadow.lastIndexOf("square") + 1, tables()), null);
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
  if (!r.ok) return `refused: ${r.reason}`;
  let out = text;
  for (const c of [...r.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

const linesOf = (text: string, ...n: number[]) => n.map((i) => text.split("\n")[i - 1]);

test("F2: المتغير المحلي يتغير في دالته وحدها، ولا يُمسّ متغير الملف ولا الحقل ولا النص ولا التعليق", () => {
  const out = rename(16, "x", "space");
  assert.deepEqual(linesOf(out, 13, 15, 16), ["    space = a.x - b.x", "        space = space + z", "    return space"]);
  // س في مستوى الملف، وس الحقل، ووسيط س=3، ومعامل اخرى: كما هي
  assert.deepEqual(linesOf(out, 3, 17, 19, 20, 21), linesOf(PROGRAM, 3, 17, 19, 20, 21));
});

test("F2: الدالة والهيكل والتعداد ومتغير الملف و«عام» في كل مواضعها، والنص والتعليق كما هما", () => {
  let out = rename(10, "after", "space2");
  assert.deepEqual(linesOf(out, 10, 17, 19), [
    `func space2(a point, b point) ${int}:`, "x = space2(point(1, 2), point(x=3, y=4))", 'print(x, " بعد ", counter)  // بعد في تعليق',
  ]);
  out = rename(2, "point", "site");
  assert.equal(out.split("point").length - 1, 0 + (PROGRAM.match(/"[^"]*نقطة[^"]*"|#.*نقطة/g)?.length ?? 0));
  assert.deepEqual(linesOf(out, 2, 10), ["struct site:", `func after(a site, b site) ${int}:`]);
  out = rename(18, "color", "sbgha");
  assert.deepEqual(linesOf(out, 5, 18), ["enum sbgha:", "l sbgha = sbgha.red"]);
  out = rename(9, "counter", "count_times");
  assert.deepEqual(linesOf(out, 9, 11, 12, 19), [
    "count_times = 0", "    global count_times", "    count_times = count_times + 1", 'print(x, " بعد ", count_times)  // بعد في تعليق',
  ]);
  // المعامل: في توقيع دالته وجسمها وحدهما
  out = rename(21, "x", "value");
  assert.deepEqual(linesOf(out, 20, 21, 23), [`func other(value ${int}) ${int}:`, "    return value * limit", "print(a + b, other(x))"]);
});

test("F2: يُرفض الاسم المستعمل، وكلمة اللغة، والاسم غير الصالح، والحقل وعضو التعداد، وما لا تعريف له", () => {
  assert.match(rename(16, "x", "z"), /^refused: The name "z" is already used/);
  assert.match(rename(9, "counter", "after"), /^refused: The name "after" is already used/);
  assert.match(rename(9, "counter", "if"), /^refused: .*keyword or a built-in name/);
  assert.match(rename(9, "counter", "print"), /^refused: .*keyword or a built-in name/);
  assert.match(rename(9, "counter", "1counter"), /^refused: .*is not a valid name/);
  assert.match(rename(9, "counter", "two words"), /^refused: .*is not a valid name/);
  assert.match(rename(18, "red", "crimson"), /^refused: .*is an enum member/);
  assert.match(rename(19, "print", "write"), /^refused: No symbol/);
  // اسم يظهر في الكود بلا تعريف (خطأ مطبعي مثلاً) مستعمل كذلك: الإعادة كانت ستربطه بالرمز
  assert.match(rename(1, "x", "not_defined", 1, "x = 1\nprint(not_defined)\n"), /^refused: The name "not_defined" is already used/);
  // اسم يظهر في نص أو تعليق فقط: ليس مستعملاً
  assert.equal(rename(1, "x", "result", 1, 'x = 1\nprint("ناتج", x)  // ناتج\n'), 'result = 1\nprint("ناتج", result)  // ناتج\n');
  // الاسم نفسه: لا تغيير
  assert.equal(rename(9, "counter", "counter"), PROGRAM);
});

test("F2 على حقل: في جسم الهيكل، وبعد النقطة من نوعه، وفي الوسائط المسمّاة لإنشائه، لا حقلَ هيكل آخر ولا متغيراً بالاسم نفسه", () => {
  const program = [
    /* 1 */ "struct point:",
    /* 2 */ `    x ${int}`,
    /* 3 */ `    y ${int} = 0`,
    /* 4 */ "struct size:",
    /* 5 */ `    x ${int}`,
    /* 6 */ `func len(n point) ${int}:`,
    /* 7 */ "    return n.x + n.y",
    /* 8 */ "a = point(x=1, y=2)",
    /* 9 */ "hh = size(x=5)",
    /* 10 */ "x = 3",
    /* 11 */ "points list[point] = [a]",
    /* 12 */ 'print(a.x, hh.x, points[0].x, x, "ا.س")  // ا.س',
    "",
  ].join("\n");
  for (const [line, nth] of [[2, 1], [7, 1], [8, 1], [12, 1]] as const) {
    const out = rename(line, "x", "x_axis", nth, program);
    assert.deepEqual(linesOf(out, 2, 5, 7, 8, 9, 10, 12), [
      `    x_axis ${int}`, `    x ${int}`, "    return n.x_axis + n.y", "a = point(x_axis=1, y=2)", "hh = size(x=5)", "x = 3",
      'print(a.x_axis, hh.x, points[0].x_axis, x, "ا.س")  // ا.س',
    ], `from line ${line}`);
  }
  // حقل الهيكل الآخر وحده
  const other = rename(9, "x", "width", 1, program);
  assert.deepEqual(linesOf(other, 2, 5, 9, 12), [`    x ${int}`, `    width ${int}`, "hh = size(width=5)", 'print(a.x, hh.width, points[0].x, x, "ا.س")  // ا.س']);
  // هيكل معمَّم يُنشأ بوسائط نوع صريحة
  const generic = `struct pair[n]:\n    first n\n    second n\nzz = pair[${int}](first=1, second=2)\nprint(zz.first)\n`;
  assert.equal(rename(2, "first", "start", 1, generic), `struct pair[n]:\n    start n\n    second n\nzz = pair[${int}](start=1, second=2)\nprint(zz.start)\n`);
});

test("F2 على حقل يُرفض: حقل بالاسم نفسه في الهيكل، واسم يُستعمل بعد نقطة أو لدالة، ونقطة لا يُعرف نوع ما قبلها", () => {
  const program = `struct point:\n    x ${int}\n    y ${int}\nfunc md(n point) ${int}:\n    return n.x\na = point(1, 2)\nprint(a.x, unknown().x)\n`;
  assert.match(rename(2, "x", "y", 1, program), /^refused: The struct "point" already has a field named "y"/);
  assert.match(rename(2, "x", "md", 1, program), /^refused: The name "md" is used after a dot or names a function/);
  assert.match(rename(2, "x", "x_axis", 1, program), /^refused: The type before "\.x" on line 7 is not known/);
  // بلا الاستعمال المجهول: تنجح
  const known = program.replace("unknown().x", "a.y");
  assert.match(rename(2, "x", "x_axis", 1, known), /return n\.x_axis\n/);
  // عضو التعداد ما زال لا يُعاد تسميته
  assert.match(rename(18, "red", "crimson"), /^refused: .*is an enum member/);
  // هيكل من وحدة أخرى بالاسم نفسه: وسيطه المسمّى ليس حقل الهيكل المحلي
  const module = "import shape\nstruct point:\n    x count\na = point(x=1)\nb = shape.point(x=2)\n";
  assert.equal(rename(3, "x", "x_axis", 1, module), "import shape\nstruct point:\n    x_axis count\na = point(x_axis=1)\nb = shape.point(x=2)\n");
});

test("F2 على حقول البرامج المرجعية: إعادة تسمية كل حقل يمكن ثم الفحص بلا أخطاء جديدة، وما يُرفض سببه نقطة مجهولة النوع", { skip: !HAS_PROGRAMS }, () => {
  const t = tables();
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".me") && !/\/errors\//.test(join(dir, e.name))) files.push(join(dir, e.name));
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
      const r = renameAt(text, field.from + 1, `${field.name}_jdyd`, t);
      if (!r.ok) {
        if (!/is not known/.test(r.reason)) broken.push(`${file}: ${field.name}: ${r.reason}`);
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
      else if (e.name.endsWith(".me") && !/\/errors\//.test(join(dir, e.name))) files.push(join(dir, e.name));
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
    const r = renameAt(text, fn.from + 1, `${fn.name}_jdyd`, t);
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
  assert.ok(renamed >= 20, `fs aaydt fyha tsmya fn2: ${renamed}`);
  assert.deepEqual(broken, []);
});
