// اتجاه النص داخل الشيفرة الإنجليزية: الشيفرة يسارية، وكل نص (أو تعليق) فيه حرف يميني مدى معزول باتجاه تلقائي، فيُقرأ
// النص العربي داخل علامتي التنصيص صحيحاً ولا يختلط بما حوله.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BidiToken, isolatesOf } from "../src/language/bidi";
import { tokenize } from "./helpers";

/** المديات المعزولة لسطر، بنصوصها. */
function isolates(line: string): string[] {
  const tokens: BidiToken[] = tokenize(line).map((t) => ({ from: t.from, to: t.to, text: t.text, kind: t.kind }));
  return isolatesOf(tokens).map((i) => line.slice(i.from, i.to));
}

test("الشيفرة بلا نص يميني لا يُعزل منها شيء", () => {
  assert.deepEqual(isolates("x = 10 - 3"), []);
  assert.deepEqual(isolates('print("hello", x)'), []);
  assert.deepEqual(isolates("q = [-1, 2]  // a comment"), []);
});

test("كل نص عربي مدى واحد بعلامتي تنصيصه، فلا يتبادل نصان موضعيهما حول عامل", () => {
  assert.deepEqual(isolates('n = "نص عربي داخل اقتباس"'), ['"نص عربي داخل اقتباس"']);
  assert.deepEqual(isolates('greeting = "مرحبا" + "عالم"'), ['"مرحبا"', '"عالم"']);
  assert.deepEqual(isolates('print("السطر\\nالثاني", 1)'), ['"السطر\\nالثاني"']);
  // نص لاتيني بجانبه لا يُعزل
  assert.deepEqual(isolates('pair = ("ok", "تم")'), ['"تم"']);
});

test("التعليق العربي: نصه بعد علامته مدى واحد (العلامة تبقى في الشيفرة اليسارية)، والرمز العربي مدى", () => {
  assert.deepEqual(isolates("x = 1  // تعليق بالعربية"), ["تعليق بالعربية"]);
  assert.deepEqual(isolates("/// وثيقة الدالة"), ["وثيقة الدالة"]);
  assert.deepEqual(isolates("x = 1 /* كتلة */ + 2"), ["كتلة"]);
  assert.deepEqual(isolates("letter = 'ب'"), ["'ب'"]);
});
