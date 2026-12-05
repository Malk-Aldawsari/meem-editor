import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Entry, closeTab, compareNames, flatten, iconKind, isWithin, moveProblem, navigate, openTab, parentOf, rangeBetween,
  remapPath, sortEntries, stemLength, topLevel, validateName, windowOf,
} from "../src/explorer/tree";

const file = (name: string): Entry => ({ name, dir: false, link: false });
const dir = (name: string): Entry => ({ name, dir: true, link: false });

test("الترتيب: المجلدات أولاً، ثم ترتيب عربي والأرقام بقيمتها", () => {
  const sorted = sortEntries([file("ياء.م"), file("10_س.م"), dir("وحدات"), file("2_س.م"), file("أحمد.م"), file("ابراهيم.م"), dir("ادوات"), file("main.م"), file("إيمان.م")]);
  assert.deepEqual(sorted.map((e) => e.name), ["ادوات", "وحدات", "2_س.م", "10_س.م", "ابراهيم.م", "أحمد.م", "إيمان.م", "ياء.م", "main.م"]);
  assert.ok(compareNames("ب", "ت") < 0 && compareNames("ت", "ب") > 0);
  // اسمان لا يفرّقهما الترتيب اللغوي يبقى ترتيبهما ثابتاً
  assert.notEqual(compareNames("احمد", "أحمد"), 0);
});

test("تسطيح الشجرة: المجلد المفتوح تليه محتوياته بعمق أكبر، والمطوي لا", () => {
  const children = new Map<string, Entry[]>([
    ["", [dir("ادوات"), dir("مطوي"), file("ا.م"), file("ا.in"), file("ب.م")]],
    ["ادوات", [dir("عميق"), file("قياس.م")]],
    ["ادوات/عميق", [file("س.م")]],
    ["مطوي", [file("لا_يظهر.م")]],
  ]);
  const rows = flatten(children, new Set(["ادوات", "ادوات/عميق"]), new Set(["مطوي"]), ".م");
  assert.deepEqual(rows.map((r) => `${" ".repeat(r.depth)}${r.path}`), ["ادوات", " ادوات/عميق", "  ادوات/عميق/س.م", " ادوات/قياس.م", "مطوي", "ا.م", "ا.in", "ب.م"]);
  assert.equal(rows[0].expanded, true);
  assert.equal(rows[4].expanded, false);
  assert.equal(rows[4].loading, true);
  assert.equal(rows.find((r) => r.path === "ا.م")!.hasInput, true);
  assert.equal(rows.find((r) => r.path === "ب.م")!.hasInput, false);
  // مجلد مفتوح تحت مجلد مطوي لا يظهر
  assert.equal(flatten(children, new Set(["ادوات/عميق"]), new Set(), ".م").length, 5);
  // صف العنصر الجديد أول ما في مجلده
  const draft = flatten(children, new Set(["ادوات"]), new Set(), ".م", { dir: "ادوات", kind: "file" });
  assert.equal(draft[1].draft, "file");
  assert.equal(draft[1].depth, 1);
  assert.equal(flatten(children, new Set(), new Set(), ".م", { dir: "", kind: "dir" })[0].draft, "dir");
});

test("التحقق من الاسم: الرموز الممنوعة والتعارض", () => {
  const siblings = ["ا.م", "ادوات"];
  for (const good of ["جديد.م", "ملف بفراغ.م", ".مخفي", "main.م", "a(1).txt"]) assert.equal(validateName(good, siblings), null, good);
  for (const bad of ["", "  ", ".", "..", "ا/ب", "ا\\ب", "س:ص", "س*", "س?", "\"س\"", "<س>", "س|ص", "-خيار", " س", "س ", "س.", "سطر\nجديد", "س".repeat(200)]) {
    assert.notEqual(validateName(bad, siblings), null, JSON.stringify(bad));
  }
  assert.match(validateName("ا.م", siblings)!, /already has an item/);
  assert.match(validateName("ادوات", siblings)!, /already has an item/);
  // إعادة التسمية إلى الاسم نفسه ليست تعارضاً
  assert.equal(validateName("ا.م", siblings, "ا.م"), null);
  assert.match(validateName("ادوات", siblings, "ا.م")!, /already has an item/);
});

test("المسارات: الأب، الاحتواء، التحويل عند النقل، والمستوى الأعلى", () => {
  assert.equal(parentOf("ا/ب/ج.م"), "ا/ب");
  assert.equal(parentOf("ج.م"), "");
  assert.ok(isWithin("ادوات/س.م", "ادوات") && isWithin("ادوات", "ادوات") && !isWithin("ادوات2/س.م", "ادوات") && isWithin("س.م", ""));
  assert.equal(remapPath("ادوات/عميق/س.م", "ادوات", "مكتبات/ادوات"), "مكتبات/ادوات/عميق/س.م");
  assert.equal(remapPath("ادوات", "ادوات", "عدة"), "عدة");
  assert.equal(remapPath("ادوات2/س.م", "ادوات", "عدة"), "ادوات2/س.م");
  assert.deepEqual(topLevel(["ا", "ا/ب.م", "ج.م", "ا/د/ه.م"]), ["ا", "ج.م"]);
});

test("النقل: لا إلى داخل النفس ولا إلى المجلد نفسه", () => {
  assert.equal(moveProblem(["ا.م"], "ادوات"), null);
  assert.equal(moveProblem(["ادوات/س.م"], ""), null);
  assert.match(moveProblem(["ادوات"], "ادوات")!, /into itself/);
  assert.match(moveProblem(["ادوات"], "ادوات/عميق")!, /into itself/);
  assert.match(moveProblem(["ادوات/س.م"], "ادوات")!, /already in this folder/);
  assert.equal(moveProblem(["ادوات/س.م", "ا.م"], "ادوات"), null, "بعضها يُنقل");
  assert.equal(moveProblem(["ادوات2"], "ادوات"), null);
});

const rows = flatten(new Map<string, Entry[]>([
  ["", [dir("ادوات"), dir("مطوي"), file("ا.م"), file("ب.م")]],
  ["ادوات", [file("قياس.م")]],
]), new Set(["ادوات"]), new Set(), ".م");

test("التحديد بـ Shift: المدى بين المرساة والهدف بترتيب الصفوف", () => {
  assert.deepEqual(rangeBetween(rows, "ادوات/قياس.م", "ا.م"), ["ادوات/قياس.م", "مطوي", "ا.م"]);
  assert.deepEqual(rangeBetween(rows, "ا.م", "ادوات"), ["ادوات", "ادوات/قياس.م", "مطوي", "ا.م"]);
  assert.deepEqual(rangeBetween(rows, null, "ب.م"), ["ب.م"]);
  assert.deepEqual(rangeBetween(rows, "اختفى.م", "ب.م"), ["ب.م"]);
});

test("التنقل بالمفاتيح: الفتح والطي يتبعان اتجاه الواجهة", () => {
  assert.deepEqual(navigate(rows, "ادوات", "ArrowDown", true), { type: "focus", path: "ادوات/قياس.م" });
  assert.deepEqual(navigate(rows, "ادوات", "ArrowUp", true), { type: "focus", path: "ادوات" });
  assert.deepEqual(navigate(rows, null, "ArrowDown", true), { type: "focus", path: "ادوات" });
  assert.deepEqual(navigate(rows, "ب.م", "ArrowDown", true), { type: "focus", path: "ب.م" });
  assert.deepEqual(navigate(rows, "ا.م", "Home", true), { type: "focus", path: "ادوات" });
  assert.deepEqual(navigate(rows, "ا.م", "End", true), { type: "focus", path: "ب.م" });
  // واجهة يمين-يسار: الأيسر يفتح، الأيمن يطوي
  assert.deepEqual(navigate(rows, "مطوي", "ArrowLeft", true), { type: "expand", path: "مطوي" });
  assert.deepEqual(navigate(rows, "ادوات", "ArrowLeft", true), { type: "focus", path: "ادوات/قياس.م" });
  assert.deepEqual(navigate(rows, "ادوات", "ArrowRight", true), { type: "collapse", path: "ادوات" });
  assert.deepEqual(navigate(rows, "ادوات/قياس.م", "ArrowRight", true), { type: "focus", path: "ادوات" });
  assert.equal(navigate(rows, "ا.م", "ArrowLeft", true), null);
  assert.equal(navigate(rows, "ا.م", "ArrowRight", true), null);
  // واجهة يسار-يمين: العكس
  assert.deepEqual(navigate(rows, "مطوي", "ArrowRight", false), { type: "expand", path: "مطوي" });
  assert.deepEqual(navigate(rows, "ادوات", "ArrowLeft", false), { type: "collapse", path: "ادوات" });
  assert.equal(navigate([], null, "ArrowDown", true), null);
});

test("الأيقونات ومدى التسمية ونافذة التمرير", () => {
  assert.equal(iconKind("س.م", false, false, ".م"), "meem");
  assert.equal(iconKind("س.in", false, false, ".م"), "input");
  assert.equal(iconKind("ادوات", true, false, ".م"), "folder");
  assert.equal(iconKind("ادوات", true, true, ".م"), "folder-open");
  assert.equal(iconKind("README.md", false, false, ".م"), "text");
  assert.equal(iconKind("Makefile", false, false, ".م"), "file");
  assert.equal(stemLength("قياس.م"), 4);
  assert.equal(stemLength(".مخفي"), 5);
  assert.equal(stemLength("بلا_امتداد"), 10);
  // من 5000 صف يُرسم ما في النافذة وهامش صغير فقط
  const [from, to] = windowOf(5000, 26 * 1000, 520, 26);
  assert.deepEqual([from, to], [992, 1028]);
  assert.deepEqual(windowOf(3, 0, 520, 26), [0, 3]);
  assert.deepEqual(windowOf(0, 0, 520, 26), [0, 0]);
});

test("التبويبات: المعاينة تبويب واحد يُستبدل، والنقر المزدوج يثبّت", () => {
  const clean = () => false;
  let s = openTab({ tabs: [], preview: null }, "ا.م", false, clean);
  assert.deepEqual(s, { tabs: ["ا.م"], preview: "ا.م", replaced: null });
  // معاينة ثانية تحلّ محل الأولى في موضعها
  s = openTab(s, "ب.م", false, clean);
  assert.deepEqual(s, { tabs: ["ب.م"], preview: "ب.م", replaced: "ا.م" });
  // النقر المزدوج على المعاين يثبّته
  s = openTab(s, "ب.م", true, clean);
  assert.deepEqual(s, { tabs: ["ب.م"], preview: null, replaced: null });
  // معاينة جديدة تضاف بجانب المثبّت
  s = openTab(s, "ج.م", false, clean);
  assert.deepEqual(s, { tabs: ["ب.م", "ج.م"], preview: "ج.م", replaced: null });
  // فتح مثبّت لملف آخر لا يمسّ المعاينة
  s = openTab(s, "د.م", true, clean);
  assert.deepEqual(s, { tabs: ["ب.م", "ج.م", "د.م"], preview: "ج.م", replaced: null });
  // العودة لتبويب مفتوح بنقرة واحدة لا تغيّر شيئاً
  assert.deepEqual(openTab(s, "ب.م", false, clean), { tabs: ["ب.م", "ج.م", "د.م"], preview: "ج.م", replaced: null });
  // معاينة فيها تعديلات غير محفوظة لا تُستبدل
  const kept = openTab(s, "ه.م", false, (n) => n === "ج.م");
  assert.deepEqual(kept, { tabs: ["ب.م", "ج.م", "د.م", "ه.م"], preview: "ه.م", replaced: null });
});

test("إغلاق تبويب: المجاور يصير معروضاً", () => {
  const s = { tabs: ["ا", "ب", "ج"], preview: "ب" };
  assert.deepEqual(closeTab(s, "ب", "ب"), { tabs: ["ا", "ج"], preview: null, active: "ج" });
  assert.deepEqual(closeTab(s, "ج", "ج"), { tabs: ["ا", "ب"], preview: "ب", active: "ب" });
  assert.deepEqual(closeTab(s, "ا", "ج"), { tabs: ["ب", "ج"], preview: "ب", active: "ج" });
  assert.deepEqual(closeTab({ tabs: ["ا"], preview: null }, "ا", "ا"), { tabs: [], preview: null, active: null });
  assert.deepEqual(closeTab(s, "غائب", "ا"), { ...s, active: "ا" });
});
