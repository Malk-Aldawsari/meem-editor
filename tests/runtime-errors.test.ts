// أخطاء التشغيل في مخرجات البرنامج لقائمة المشاكل: E0428 وE0429 وE0430 (ميم 0.10.0) بموضعي الإنشاء والتحرير.
// المخرجات من المجمّع المثبَّت نفسه على برامجه المرجعية (تشغيل مباشر بلا خيارات: الكاشف افتراضي)، لا نصوص منسوخة.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { outputAfter, parseRuntimeErrors } from "../src/language/runtime";
import { HAS_PROGRAMS, PROGRAMS, compiler } from "./helpers";

const run = (folder: string, name: string) => {
  const r = compiler([`${name}.م`], "", join(PROGRAMS, folder));
  return { code: r.code, lines: `${r.stdout}${r.stderr}`.split("\n") };
};
const detectorDefault = () => /--release/.test(compiler(["--help"]).stdout + compiler(["--help"]).stderr);

test("E0429: الموضع، والمعرّف، وموضعا الإنشاء والتحرير مواضعَ مرتبطة في الملف نفسه", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("ذاكرة", "كاشف_قائمة_باسم_اخر");
  assert.equal(code, 3);
  const [p, ...more] = parseRuntimeErrors(lines, "ذاكرة/كاشف_قائمة_باسم_اخر.م");
  assert.equal(more.length, 0);
  assert.equal(p.diag.id, "E0429");
  assert.equal(p.file, "ذاكرة/كاشف_قائمة_باسم_اخر.م");
  assert.deepEqual([p.diag.line, p.diag.column], [6, 7]);
  assert.equal(p.diag.message, "استعمال القائمة أو القاموس بعد التحرير");
  assert.deepEqual(p.related.map((r) => [r.kind, r.file, r.line]), [["created", "ذاكرة/كاشف_قائمة_باسم_اخر.م", 2], ["freed", "ذاكرة/كاشف_قائمة_باسم_اخر.م", 4]]);
});

test("E0430: موضع الإنشاء في المكتبة القياسية (ليس في المشروع) والتحرير في الملف", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("ذاكرة", "كاشف_عرض_معلق");
  assert.equal(code, 3);
  const [p] = parseRuntimeErrors(lines, "ذاكرة/كاشف_عرض_معلق.م");
  assert.equal(p.diag.id, "E0430");
  assert.equal(p.file, "ذاكرة/كاشف_عرض_معلق.م");
  assert.deepEqual([p.diag.line, p.diag.column], [7, 1]);
  const [created, freed] = p.related;
  assert.equal(created.kind, "created");
  // الإنشاء في المكتبة القياسية (0.10: «<stdlib>/مسارات.م:29»، وليس ملفاً في المشروع)، أو في الملف نفسه (منذ 0.13
  // يُنسب إلى سطر المستخدم: «كاشف_عرض_معلق.م:3»)
  if (created.label.startsWith("<stdlib>/")) assert.equal(created.file, null, "<stdlib> ليس ملفاً في المشروع");
  else assert.equal(created.file, "ذاكرة/كاشف_عرض_معلق.م", created.label);
  assert.ok(created.line > 0, created.label);
  assert.deepEqual([freed.kind, freed.file, freed.line], ["freed", "ذاكرة/كاشف_عرض_معلق.م", 6]);
});

test("E0428 (بلا موضعين) وخطأ تشغيل عادي، وما طبعه البرنامج قبل الخطأ لا يُحسب", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("اخطاء", "حاوية_بعد_تحرير");
  assert.equal(code, 3);
  const problems = parseRuntimeErrors(lines, "اخطاء/حاوية_بعد_تحرير.م");
  assert.equal(problems.length, 1);
  assert.equal(problems[0].diag.id, "E0428");
  // الموضع كما في الملف المرجعي للمجمّع نفسه (البرنامج المرجعي تغيّر بين الإصدارات)
  const printed = /سطر (\d+):(\d+)/.exec(readFileSync(join(PROGRAMS, "اخطاء", "حاوية_بعد_تحرير.out"), "utf-8"))!;
  assert.deepEqual([problems[0].diag.line, problems[0].diag.column], [Number(printed[1]), Number(printed[2])]);
  assert.deepEqual(problems[0].related, []);
  assert.ok(problems[0].diag.message.includes("'ق'"));
});

test("مخرجات آخر تشغيل: ما بعد صدى الأمر الأخير، لا خطأ تشغيل سابق", () => {
  const command = "meem 'ا.م'";
  const lines = [
    "$ meem 'ا.م'", "[خطأ تشغيل E0429] سطر 6:7 - قديم (أُنشئت في السطر 2 وحُرّرت في السطر 4)",
    "$ meem 'ا.م'", "ناتج سليم", "$",
  ];
  assert.deepEqual(outputAfter(lines, command), ["ناتج سليم", "$"]);
  assert.equal(parseRuntimeErrors(outputAfter(lines, command), "ا.م").length, 0);
  // برنامج يطبع نصاً يشبه الخطأ في وسط سطر: لا يُعدّ (السطر يجب أن يبدأ بالوسم)
  assert.equal(parseRuntimeErrors(["قال: [خطأ تشغيل E0429] سطر 1:1 - مزحة"], "ا.م").length, 0);
});

test("خطأ تشغيل بلا موضع (E0342 تجاوز عمق العودية): يُعدّ للملف كله", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("امان", "عودية_بلا_نهاية");
  assert.equal(code, 3);
  const problems = parseRuntimeErrors(lines, "امان/عودية_بلا_نهاية.م");
  assert.equal(problems.length, 1);
  const [p] = problems;
  assert.equal(p.diag.id, "E0342");
  assert.equal(p.file, "امان/عودية_بلا_نهاية.م");
  assert.deepEqual([p.diag.line, p.diag.column, p.diag.severity], [0, 0, "error"]);
  assert.ok(p.diag.message.startsWith("تجاوز عمق العودية"), p.diag.message);
});
