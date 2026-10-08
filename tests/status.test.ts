import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyExit, explainExit } from "../src/run/status";
import { LOCATION, LOCATION_LOOSE } from "../src/language/diagnostics";
import { ExitEvent } from "../src/types";
import { compiler } from "./helpers";

const exit = (code: number | null, reason: ExitEvent["reason"] = "exited"): ExitEvent =>
  ({ run_id: 1, code, reason, duration_ms: 10 });
const ctx = { output: "", timeoutSecs: 5, debugAvailable: true, debugUsed: false };

test("كل رمز خروج وكل سبب إنهاء له حالة مميزة", () => {
  const kinds = [
    classifyExit(exit(0), false), classifyExit(exit(0), true), classifyExit(exit(2), false), classifyExit(exit(3), false),
    classifyExit(exit(1), false), classifyExit(exit(null), false), classifyExit(exit(77), false),
    classifyExit(exit(null, "stopped"), false), classifyExit(exit(null, "timeout"), false),
  ];
  assert.deepEqual(kinds.map((k) => k.kind), ["ok", "warnings", "compile", "runtime", "internal", "crashed", "other", "stopped", "timeout"]);
  assert.equal(new Set(kinds.map((k) => k.label)).size, kinds.length, "تسمية مختلفة لكل حالة");
  // الإيقاف والمهلة يغلبان رمز الخروج (العملية قُتلت)
  assert.equal(classifyExit(exit(3, "stopped"), false).kind, "stopped");
  assert.equal(classifyExit(exit(0, "timeout"), false).kind, "timeout");
});

test("الخطأ الداخلي: يقول إنه خلل في المجمّع ويدعو لنسخ الخطأ", () => {
  const internal = classifyExit(exit(1), false);
  const text = explainExit(internal, { ...ctx, output: "\n[خطأ داخلي في المجمّع] KeyError: 'x'\n" }).join("\n");
  assert.match(text, /خلل في المجمّع نفسه وليس في برنامجك/);
  assert.match(text, /انسخ الخطأ/);
  assert.match(text, /--debug/);
  assert.doesNotMatch(explainExit(internal, { ...ctx, debugUsed: true }).join("\n"), /--debug/);
  assert.doesNotMatch(explainExit(internal, { ...ctx, debugAvailable: false }).join("\n"), /--debug/);
  assert.match(explainExit(internal, ctx).join("\n"), /بيئة التشغيل/);
  assert.match(explainExit(classifyExit(exit(null), false), ctx).join("\n"), /انسخ المخرجات/);
  assert.match(explainExit(classifyExit(exit(null, "timeout"), false), ctx).join("\n"), /5 ث/);
  for (const code of [0, 2, 3]) assert.deepEqual(explainExit(classifyExit(exit(code), false), ctx), []);
  assert.deepEqual(explainExit(classifyExit(exit(null, "stopped"), false), ctx), []);
});

test("رموز خروج المجمّع الحقيقي وصيغة خطأ التشغيل (سطر:عمود ثم نص السطر)", () => {
  const dir = mkdtempSync(join(tmpdir(), "mim-status-"));
  try {
    const run = (source: string) => {
      writeFileSync(join(dir, "ب.م"), source);
      return compiler(["ب.م"], "", dir);
    };
    assert.equal(run('اطبع("تم")\n').code, 0);
    assert.equal(run("اطبع(غير_معرف)\n").code, 2);
    const crash = run('قَائِمَة = [1, 2]\nاطبع("قبل")\nاطبع("😀", قَائِمَة[5])\n');
    assert.equal(crash.code, 3);
    assert.match(crash.stdout, /قبل/);
    // السطر والعمود يصيران رابطاً في لوحة المخرجات، ونص السطر يليهما كما كُتب
    const lines = crash.stderr.trim().split("\n");
    const where = [...lines[0].matchAll(LOCATION)][0];
    assert.ok(where, crash.stderr);
    assert.equal(Number(where[1]), 3);
    assert.equal(lines[1].trim(), 'اطبع("😀", قَائِمَة[5])');
    assert.equal(compiler(["غير_موجود.م"], "", dir).code, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("روابط المواضع: «سطر N» بلا عمود تُقبل في رسائل المجمّع فقط", () => {
  const find = (re: RegExp, text: string) => [...text.matchAll(re)].map((m) => [Number(m[1]), m[2] ? Number(m[2]) : 1]);
  const report = "[ذاكرة] خانات لم تُحرَّر: 7 من 9 (88 بايت)\n  سطر 6: مؤشر[عدد] × 1\n  سطر 13: مؤشر[قائمة[عدد]] × 1";
  assert.deepEqual(find(LOCATION_LOOSE, report), [[6, 1], [13, 1]]);
  assert.deepEqual(find(LOCATION, report), []);
  const double = "[خطأ تشغيل] سطر 8:1 - تحرير مزدوج: أُنشئت الخانة في السطر 4 وحُرّرت في السطر 6";
  assert.deepEqual(find(LOCATION_LOOSE, double), [[8, 1], [4, 1], [6, 1]]);
  assert.deepEqual(find(LOCATION, double), [[8, 1]]);
});
