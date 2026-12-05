import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { fixTransaction, minimalChange } from "../src/language/fix";
import { check, compiler, tables } from "./helpers";

const OLD = 'struct person:\n    name\n    age\nm[3] = [1, 2, 3]\nsh = person("ع", 3)\nprint(sh, m)\n';

/** ما يفعله أمر الخلفية fix_code: نسخة في مجلد مؤقت، --fix عليها، ثم قراءة الملف المجاور الناتج. */
function fixInTemp(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "mim-fix-"));
  try {
    writeFileSync(join(dir, "file.me"), source);
    const run = compiler(["--fix", "file.me"], "", dir);
    const produced = readdirSync(dir).filter((f) => f !== "file.me" && f.endsWith(".me"));
    return {
      // التقرير على stdout؛ وإن منعت أخطاء الترجمة الإصلاح فنصها على stderr
      code: run.code, report: run.stdout + run.stderr,
      original: readFileSync(join(dir, "file.me"), "utf-8"),
      fixed: produced.length ? readFileSync(join(dir, produced[0]), "utf-8") : null,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
    assert.equal(existsSync(dir), false);
  }
}

test("أصغر استبدال", () => {
  assert.equal(minimalChange("ابج", "ابج"), null);
  assert.deepEqual(minimalChange("ا ب ج", "ا س ج"), { from: 2, to: 3, insert: "س" });
  assert.deepEqual(minimalChange("اب", "ابج"), { from: 2, to: 2, insert: "ج" });
  assert.deepEqual(minimalChange("ابج", "اج"), { from: 1, to: 2, insert: "" });
  assert.deepEqual(minimalChange("", "نص"), { from: 0, to: 0, insert: "نص" });
  assert.deepEqual(minimalChange("ااا", "اا"), { from: 2, to: 3, insert: "" });
});

test("الإصلاح يعمل على نسخة مؤقتة، والأصل لا يُمسّ", { skip: !tables().info.features.includes("fix") }, () => {
  const r = fixInTemp(OLD);
  assert.equal(r.code, 0);
  assert.equal(r.original, OLD);
  assert.ok(r.fixed && r.fixed !== OLD, r.report);
  // الأصل فيه صيغ قديمة (أخطاء منذ 0.8.0، وتحذيرات قبله)، والناتج بلا شيء منها
  const old = check(OLD).summary;
  assert.ok(old.errors + old.warnings > 0, JSON.stringify(old));
  assert.deepEqual([check(r.fixed!).summary.errors, check(r.fixed!).summary.warnings], [0, 0]);
  // ملف بلا صيغ قديمة، وملف فيه خطأ: لا ملف ناتج، والتقرير يشرح
  const clean = fixInTemp('print("تم")\n');
  assert.equal(clean.fixed, null);
  assert.ok(clean.report.trim().length > 0);
  const broken = fixInTemp("print(not_defined\n");
  assert.equal(broken.fixed, null);
  assert.equal(broken.code, 2);
});

test("تطبيق الإصلاح تعديل واحد: Ctrl+Z واحدة تعيد النص كله", { skip: !tables().info.features.includes("fix") }, () => {
  const fixed = fixInTemp(OLD).fixed!;
  let state = EditorState.create({ doc: OLD, extensions: [history()] });
  const dispatch = (tr: Transaction) => { state = tr.state; };
  // تعديل للمستخدم قبل الإصلاح، ليتأكد أن التراجع يقف عند حدّ الإصلاح
  dispatch(state.update({ changes: { from: OLD.length, insert: "// تعليق\n" }, userEvent: "input.type" }));
  const beforeFix = state.doc.toString();
  const expected = fixInTemp(beforeFix).fixed!;

  dispatch(state.update({ ...fixTransaction(state, expected)!, annotations: Transaction.addToHistory.of(true) }));
  assert.equal(state.doc.toString(), expected);
  assert.notEqual(expected, fixed + "x");
  assert.equal(fixTransaction(state, expected), null, "لا شيء يُطبَّق مرتين");

  assert.ok(undo({ state, dispatch }));
  assert.equal(state.doc.toString(), beforeFix, "تراجع واحد يلغي الإصلاح كله");
  assert.ok(redo({ state, dispatch }));
  assert.equal(state.doc.toString(), expected);
  assert.ok(undo({ state, dispatch }));
  assert.ok(undo({ state, dispatch }));
  assert.equal(state.doc.toString(), OLD, "وتراجع ثانٍ يلغي تعديل المستخدم السابق");
});
