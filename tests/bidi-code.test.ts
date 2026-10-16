import assert from "node:assert/strict";
import { test } from "node:test";
import { BidiToken, isUnaryMinus, isolatesOf } from "../src/language/bidi";
import { tables, tokenize } from "./helpers";

/** المديات المعزولة لسطر، بنصوصها: «نص» من اليمين، و«‹نص›» يساري. */
function isolates(line: string): string[] {
  const tokens: BidiToken[] = tokenize(line).map((t) => ({
    from: t.from, to: t.to, text: t.text, operator: /Operator/.test(t.kind), number: /Number/.test(t.kind),
  }));
  return isolatesOf(tokens, line, 0, new Set(tables().keywords.keys())).map((i) => (i.ltr ? `‹${line.slice(i.from, i.to)}›` : line.slice(i.from, i.to)));
}

test("عزل القطع كما في الموقع: كل قطعة مدى مستقل من اليمين", () => {
  assert.deepEqual(isolates("س = 10-3"), ["س", "=", "10", "-", "3"]);
  assert.deepEqual(isolates("س+1"), ["س", "+", "1"]);
  assert.deepEqual(isolates("ا<=ب"), ["ا", "<=", "ب"]);
  assert.deepEqual(isolates('ن = "نص عربي داخل اقتباس"'), ["ن", "=", '"نص عربي داخل اقتباس"']);
  assert.deepEqual(isolates("ق = [1, 2, 3]"), ["ق", "=", "[", "1", ",", "2", ",", "3", "]"]);
  assert.deepEqual(isolates("اطبع(س - 1)"), ["اطبع", "(", "س", "-", "1", ")"]);
});

test("السالب الملتصق بعدد قطعة واحدة يسارية، والطرح لا", () => {
  assert.deepEqual(isolates("س = -5"), ["س", "=", "‹-5›"]);
  assert.deepEqual(isolates("-5"), ["‹-5›"]);
  assert.deepEqual(isolates("اطبع(-3.5, س)"), ["اطبع", "(", "‹-3.5›", ",", "س", ")"]);
  assert.deepEqual(isolates("ق = [-1, 2]"), ["ق", "=", "[", "‹-1›", ",", "2", "]"]);
  assert.deepEqual(isolates("س = 2 * -4"), ["س", "=", "2", "*", "‹-4›"]);
  // طرح: بعد عدد أو اسم أو قوس مغلق
  assert.deepEqual(isolates("س = 10-3"), ["س", "=", "10", "-", "3"]);
  assert.deepEqual(isolates("س = ص-3"), ["س", "=", "ص", "-", "3"]);
  assert.deepEqual(isolates("س = (ا)-3"), ["س", "=", "(", "ا", ")", "-", "3"]);
  // بعد كلمة مفتاحية: سالب
  const ret = [...tables().keywords.values()].find((k) => k.role === "return")!.word;
  assert.deepEqual(isolates(`${ret} -1`), [ret, "‹-1›"]);
});

test("قاعدة السالب نفسها التي في الموقع", () => {
  const kw = new Set(["ارجع"]);
  for (const before of ["", "   ", "س = ", "ف(", "[", "ا, ", "س: ", "ا < ", "ا + ", "ا - ", "ا * ", "ارجع ", "(ارجع"]) assert.ok(isUnaryMinus(before, kw), JSON.stringify(before));
  for (const before of ["10", "س ", "ف(ا)", "ق[0]", "اسم"]) assert.ok(!isUnaryMinus(before, kw), JSON.stringify(before));
});
