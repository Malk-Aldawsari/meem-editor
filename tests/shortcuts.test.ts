// قائمة الاختصارات المعروضة (F1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { SHORTCUTS } from "../src/shortcuts";

test("قائمة الاختصارات: فيها البحث والاستبدال والحفظ والطرفية، بلا تكرار في المجموعة", () => {
  const all = SHORTCUTS.flatMap((g) => g.items.flatMap((s) => s.keys));
  for (const k of ["Ctrl+F", "Ctrl+H", "Ctrl+S", "Ctrl+W", "Ctrl+Z", "Ctrl+`", "F1"]) assert.ok(all.includes(k), k);
  for (const g of SHORTCUTS) {
    const keys = g.items.flatMap((s) => s.keys);
    assert.equal(new Set(keys).size, keys.length, `key repeated in «${g.group}»`);
    for (const k of keys) assert.ok(!/[\u0600-\u06FF]/.test(k), `str arby inside key2 ${k}`);
  }
});
