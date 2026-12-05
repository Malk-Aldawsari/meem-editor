// أخطاء التشغيل في مخرجات البرنامج لقائمة المشاكل: E0428 وE0429 وE0430 (ميم 0.10.0) بموضعي الإنشاء والتحرير.
// المخرجات من المجمّع المثبَّت نفسه على برامجه المرجعية (تشغيل مباشر بلا خيارات: الكاشف افتراضي)، لا نصوص منسوخة.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { outputAfter, parseRuntimeErrors } from "../src/language/runtime";
import { HAS_PROGRAMS, PROGRAMS, compiler } from "./helpers";

const run = (folder: string, name: string) => {
  const r = compiler([`${name}.me`], "", join(PROGRAMS, folder));
  return { code: r.code, lines: `${r.stdout}${r.stderr}`.split("\n") };
};
const detectorDefault = () => /--release/.test(compiler(["--help"]).stdout + compiler(["--help"]).stderr);

test("E0429: الموضع، والمعرّف، وموضعا الإنشاء والتحرير مواضعَ مرتبطة في الملف نفسه", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("memory", "tracker_list_as_last");
  assert.equal(code, 3);
  const [p, ...more] = parseRuntimeErrors(lines, "memory/tracker_list_as_last.me");
  assert.equal(more.length, 0);
  assert.equal(p.diag.id, "E0429");
  assert.equal(p.file, "memory/tracker_list_as_last.me");
  assert.deepEqual([p.diag.line, p.diag.column], [6, 8]);
  assert.equal(p.diag.message, "using the list or the map after it was freed");
  assert.deepEqual(p.related.map((r) => [r.kind, r.file, r.line]), [["created", "memory/tracker_list_as_last.me", 2], ["freed", "memory/tracker_list_as_last.me", 4]]);
});

test("E0430: موضع الإنشاء في المكتبة القياسية (ليس في المشروع) والتحرير في الملف", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("memory", "tracker_width_pending");
  assert.equal(code, 3);
  const [p] = parseRuntimeErrors(lines, "memory/tracker_width_pending.me");
  assert.equal(p.diag.id, "E0430");
  assert.equal(p.file, "memory/tracker_width_pending.me");
  assert.deepEqual([p.diag.line, p.diag.column], [7, 1]);
  const [created, freed] = p.related;
  assert.equal(created.kind, "created");
  // الإنشاء في المكتبة القياسية (0.10: «<stdlib>/مسارات.م:29»، وليس ملفاً في المشروع)، أو في الملف نفسه (منذ 0.13
  // يُنسب إلى سطر المستخدم: «كاشف_عرض_معلق.م:3»)
  if (created.label.startsWith("<stdlib>/")) assert.equal(created.file, null, "<stdlib> ليس ملفاً في المشروع");
  else assert.equal(created.file, "memory/tracker_width_pending.me", created.label);
  assert.ok(created.line > 0, created.label);
  assert.deepEqual([freed.kind, freed.file, freed.line], ["freed", "memory/tracker_width_pending.me", 6]);
});

test("E0428 (بلا موضعين) وخطأ تشغيل عادي، وما طبعه البرنامج قبل الخطأ لا يُحسب", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("errors", "container_after_free");
  assert.equal(code, 3);
  const problems = parseRuntimeErrors(lines, "errors/container_after_free.me");
  assert.equal(problems.length, 1);
  assert.equal(problems[0].diag.id, "E0428");
  // الموضع كما في الملف المرجعي للمجمّع نفسه (البرنامج المرجعي تغيّر بين الإصدارات)
  const printed = /line (\d+):(\d+)/.exec(readFileSync(join(PROGRAMS, "errors", "container_after_free.out"), "utf-8"))!;
  assert.deepEqual([problems[0].diag.line, problems[0].diag.column], [Number(printed[1]), Number(printed[2])]);
  assert.deepEqual(problems[0].related, []);
  assert.ok(problems[0].diag.message.includes("'q'"));
});

test("مخرجات آخر تشغيل: ما بعد صدى الأمر الأخير، لا خطأ تشغيل سابق", () => {
  const command = "meem 'a.me'";
  const lines = [
    "$ meem 'a.me'", "[runtime error E0429] line 6:7 - old (it was made on line 2 and freed on line 4)",
    "$ meem 'a.me'", "a clean result", "$",
  ];
  assert.deepEqual(outputAfter(lines, command), ["a clean result", "$"]);
  assert.equal(parseRuntimeErrors(outputAfter(lines, command), "a.me").length, 0);
  // برنامج يطبع نصاً يشبه الخطأ في وسط سطر: لا يُعدّ (السطر يجب أن يبدأ بالوسم)
  assert.equal(parseRuntimeErrors(["said: [runtime error E0429] line 1:1 - a joke"], "a.me").length, 0);
});

test("خطأ تشغيل بلا موضع (E0342 تجاوز عمق العودية): يُعدّ للملف كله", { skip: !HAS_PROGRAMS || !detectorDefault() }, () => {
  const { code, lines } = run("safety", "recursion_no_end");
  assert.equal(code, 3);
  const problems = parseRuntimeErrors(lines, "safety/recursion_no_end.me");
  assert.equal(problems.length, 1);
  const [p] = problems;
  assert.equal(p.diag.id, "E0342");
  assert.equal(p.file, "safety/recursion_no_end.me");
  assert.deepEqual([p.diag.line, p.diag.column, p.diag.severity], [0, 0, "error"]);
  assert.ok(p.diag.message.startsWith("the recursion depth was exceeded"), p.diag.message);
});
