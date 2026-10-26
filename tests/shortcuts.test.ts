// لوحة البحث بعبارات عربية (كل عبارة تظهر من مكتبات CodeMirror المستعملة لها ترجمة)، وقائمة الاختصارات المعروضة.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { ARABIC_PHRASES } from "../src/components/editorKeys";
import { SHORTCUTS } from "../src/shortcuts";

const require = createRequire(import.meta.url);

test("عبارات CodeMirror الظاهرة (البحث والاستبدال، الذهاب إلى سطر، التشخيصات، الإكمال) كلها مترجمة", () => {
  const missing: string[] = [];
  let seen = 0;
  for (const pkg of ["@codemirror/search", "@codemirror/lint", "@codemirror/autocomplete"]) {
    const source = readFileSync(require.resolve(pkg), "utf8");
    for (const m of source.matchAll(/phrase\((?:[\w.]+,\s*)?"([^"]+)"/g)) {
      seen++;
      if (!(m[1] in ARABIC_PHRASES)) missing.push(`${pkg}: ${m[1]}`);
    }
  }
  assert.ok(seen >= 15, `عبارات وُجدت: ${seen}`);
  assert.deepEqual([...new Set(missing)], []);
  for (const [en, ar] of Object.entries(ARABIC_PHRASES)) {
    assert.ok(/[؀-ۿ]/.test(ar), `${en} → ${ar}`);
    assert.equal((en.match(/\$/g) ?? []).length, (ar.match(/\$/g) ?? []).length, `موضع العدد في «${en}»`);
  }
});

test("قائمة الاختصارات: فيها البحث والاستبدال والحفظ والطرفية، بلا تكرار في المجموعة", () => {
  const all = SHORTCUTS.flatMap((g) => g.items.flatMap((s) => s.keys));
  for (const k of ["Ctrl+F", "Ctrl+H", "Ctrl+S", "Ctrl+W", "Ctrl+Z", "Ctrl+`", "F1"]) assert.ok(all.includes(k), k);
  for (const g of SHORTCUTS) {
    const keys = g.items.flatMap((s) => s.keys);
    assert.equal(new Set(keys).size, keys.length, `مفتاح مكرر في «${g.group}»`);
    for (const k of keys) assert.ok(!/[\u0600-\u06FF]/.test(k), `نص عربي داخل المفتاح ${k}`);
  }
});
