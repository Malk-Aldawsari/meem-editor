import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { encodeMouse, keyToBytes, shellQuote } from "../src/terminal/keys";
import { EDITOR_MIN, TERMINAL_MIN, clampTerminalHeight } from "../src/terminal/layout";

const key = (k: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; code: string }> = {}) =>
  ({ key: k, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test("المفاتيح الخاصة ← بايتات الطرفية", () => {
  assert.equal(keyToBytes(key("Enter"), false), "\r");
  assert.equal(keyToBytes(key("Backspace"), false), "\x7f");
  assert.equal(keyToBytes(key("Tab"), false), "\t");
  assert.equal(keyToBytes(key("Tab", { shiftKey: true }), false), "\x1b[Z");
  assert.equal(keyToBytes(key("ArrowUp"), false), "\x1b[A");
  assert.equal(keyToBytes(key("ArrowUp"), true), "\x1bOA", "وضع مؤشر التطبيق (vim)");
  assert.equal(keyToBytes(key("ArrowLeft", { ctrlKey: true }), false), "\x1b[1;5D");
  assert.equal(keyToBytes(key("Delete"), false), "\x1b[3~");
  assert.equal(keyToBytes(key("F5"), false), "\x1b[15~");
  // Ctrl+حرف بالموضع الفيزيائي للمفتاح: يعمل والتخطيط عربي (المفتاح C يكتب «ؤ»)
  assert.equal(keyToBytes(key("ؤ", { ctrlKey: true, code: "KeyC" }), false), "\x03");
  assert.equal(keyToBytes(key("d", { ctrlKey: true, code: "KeyD" }), false), "\x04");
  assert.equal(keyToBytes(key("l", { ctrlKey: true, code: "KeyL" }), false), "\x0c");
  assert.equal(keyToBytes(key("b", { altKey: true }), false), "\x1bb");
  // الأحرف المطبوعة لا تمر من هنا (تأتي من حقل الإدخال)
  assert.equal(keyToBytes(key("a"), false), null);
  assert.equal(keyToBytes(key("ب"), false), null);
});

test("تقارير الفأرة بالصيغة التي طلبها البرنامج", () => {
  const at = { col: 9, row: 4 };
  assert.equal(encodeMouse({ kind: "press", button: 0, ...at }, ""), null, "البرنامج لم يطلب الفأرة");
  assert.equal(encodeMouse({ kind: "press", button: 0, ...at }, "cs"), "\x1b[<0;10;5M");
  assert.equal(encodeMouse({ kind: "release", button: 0, ...at }, "cs"), "\x1b[<0;10;5m");
  assert.equal(encodeMouse({ kind: "press", button: 2, ...at, ctrl: true }, "cs"), "\x1b[<18;10;5M");
  assert.equal(encodeMouse({ kind: "wheel", button: 0, ...at }, "cs"), "\x1b[<64;10;5M");
  assert.equal(encodeMouse({ kind: "wheel", button: 1, ...at }, "cs"), "\x1b[<65;10;5M");
  // السحب يُبلَّغ فقط إن طُلب، والحركة بلا زر فقط في وضع الحركة
  assert.equal(encodeMouse({ kind: "move", button: 0, ...at }, "cs"), null);
  assert.equal(encodeMouse({ kind: "move", button: 0, ...at }, "cds"), "\x1b[<32;10;5M");
  assert.equal(encodeMouse({ kind: "move", button: -1, ...at }, "cds"), null);
  assert.equal(encodeMouse({ kind: "move", button: -1, ...at }, "cms"), "\x1b[<35;10;5M");
  // الترميز القديم (بلا SGR): ثلاثة أحرف
  assert.equal(encodeMouse({ kind: "press", button: 0, ...at }, "c"), "\x1b[M" + String.fromCharCode(32, 42, 37));
  assert.equal(encodeMouse({ kind: "release", button: 0, ...at }, "c"), "\x1b[M" + String.fromCharCode(35, 42, 37));
  assert.equal(encodeMouse({ kind: "press", button: 0, col: 300, row: 1 }, "c"), null);
});

test("اقتباس المسارات لسطر أوامر الصدفة: فراغات ورموز عربية وعلامات اقتباس", () => {
  assert.equal(shellQuote("main.m"), "main.m");
  assert.equal(shellQuote("--strict"), "--strict");
  assert.equal(shellQuote("برنامج.م"), "'برنامج.م'");
  assert.equal(shellQuote("مجلد فيه فراغ/ملف (1).م"), "'مجلد فيه فراغ/ملف (1).م'");
  assert.equal(shellQuote("it's.م"), `'it'\\''s.م'`);
  assert.equal(shellQuote(""), "''");
  // الصدفة الحقيقية تعيد الوسيط كما هو
  for (const arg of ["برنامج.م", "مجلد فيه فراغ/ملف (1).م", "it's \"x\" $HOME `id` \\n ؛ * ?.م", "-خيار", ""]) {
    for (const shell of ["/bin/sh", "/bin/bash"]) {
      const out = execFileSync(shell, ["-c", `printf '%s' ${shellQuote(arg)}`], { encoding: "utf-8" });
      assert.equal(out, arg, `${shell}: ${arg}`);
    }
  }
});

test("ارتفاع لوحة الطرفية عند السحب: حدّ أدنى للوحة وحدّ أدنى يبقى للمحرر", () => {
  assert.equal(clampTerminalHeight(300, 700), 300);
  assert.equal(clampTerminalHeight(10, 700), TERMINAL_MIN);
  assert.equal(clampTerminalHeight(-50, 700), TERMINAL_MIN);
  assert.equal(clampTerminalHeight(5000, 700), 700 - EDITOR_MIN);
  assert.equal(clampTerminalHeight(333.4, 700), 333);
  // نافذة أصغر من الحدّين معاً: اللوحة تأخذ حدّها الأدنى
  assert.equal(clampTerminalHeight(300, 150), TERMINAL_MIN);
});
