// مستكشف الملفات في سيناريو الاختبار: الشجرة والتبويبات والعمليات على القرص، بلقطة لكل حالة.
// تُشغَّل ضمن السيناريو الكامل، أو وحدها بـ tests/e2e/run.sh --explorer
import { invoke } from "@tauri-apps/api/core";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import type { Row, TabsState } from "../explorer/tree";
import type { Doc, Settings } from "../types";
import { Test, check, clear, q, report, screenText, send, shot, showTerminal, sleep, waitFor } from "./terminal";

interface Hooks {
  explorer: () => { reveal: (path: string) => Promise<void>; rows: () => Row[]; refresh: () => Promise<void> } | null;
  tabs: () => TabsState;
  docs: () => Record<string, Doc>;
  active: () => string | null;
  settings: () => Settings | null;
  view: () => EditorView | null;
}
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const project = () => import.meta.env.VITE_E2E_PROJECT as string;
const ex = () => hooks().explorer()!;
const paths = () => ex().rows().map((r) => r.path);
const row = (path: string) => q(`file-${path}`) ?? q(`dir-${path}`);
const tree = () => q("file-tree")!;
const headerText = () => q("header-file")?.textContent ?? "";
const editorText = () => hooks().view()?.state.doc.toString() ?? "";
const listed = (dir: string) => invoke<{ name: string }[]>("tree_list", { dir, hidden: true }).then((e) => e.map((x) => x.name), () => null as string[] | null);
const disk = async (name: string) => (await invoke<{ content: string }>("read_file", { name })).content;

async function reveal(path: string) {
  await ex().reveal(path);
  await sleep(90);            // التحديد والتركيز يُرسمان بعد عودة الوعد
  return waitFor(`صف ${path}`, () => row(path)?.className.includes("focused") && row(path));
}
function mouse(el: Element, type: string, init: MouseEventInit = {}) {
  const box = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, ...init }));
}
/** نقرة على صف. بلا مفتاح تعديل يُمرَّر إلى الصف أولاً (الصفوف خارج النافذة غير مرسومة). */
async function clickRow(path: string, init: MouseEventInit = {}) {
  const plain = !init.ctrlKey && !init.shiftKey;
  mouse(plain ? await reveal(path) : await waitFor(`صف ${path}`, () => row(path)), "click", init);
  await sleep(120);
}
async function treeKey(key: string, init: KeyboardEventInit = {}) {
  tree().focus();
  tree().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await sleep(150);
}
async function typeName(text: string, commit = true) {
  const input = (await waitFor("حقل التسمية", () => q("tree-input"))) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(80);
  if (!commit) return;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await waitFor("إغلاق حقل التسمية", () => !q("tree-input"));
}
async function menuOn(path: string) {
  const el = await reveal(path);
  mouse(el, "contextmenu", { button: 2 });
  return waitFor("القائمة السياقية", () => q("tree-menu"));
}
async function pick(id: string) {
  const item = (await waitFor(`بند ${id}`, () => q(`menu-${id}`))) as HTMLButtonElement;
  check(!item.disabled, `البند ${id} معطّل`);
  item.click();
  await sleep(150);
}
async function closeAllTabs() {
  for (const name of [...hooks().tabs().tabs]) {
    q(`tab-close-${name}`)?.click();
    await sleep(80);
    q("close-tab-discard")?.click();
    await sleep(80);
  }
  await waitFor("إغلاق التبويبات", () => hooks().tabs().tabs.length === 0);
}
async function setText(text: string) {
  const view = await waitFor("المحرر", () => hooks().view());
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  await sleep(100);
}
const tabClass = (name: string) => q(`tab-${name}`)?.className ?? "(لا تبويب)";
const selectedCount = () => document.querySelectorAll('[data-testid="file-tree"] .tree-row.selected').length;
/** يسحب من صف إلى صف بأحداث فأرة (ضغط، تحريك على مراحل، إفلات). */
async function dragRow(from: string, to: string | null, drop = true) {
  const source = (await waitFor(`صف ${from}`, () => row(from))).getBoundingClientRect();
  const targetEl = to === null ? tree() : await waitFor(`صف ${to}`, () => row(to));
  const target = targetEl.getBoundingClientRect();
  const a = { x: source.left + source.width / 2, y: source.top + source.height / 2 };
  const b = to === null ? { x: target.left + target.width / 2, y: target.bottom - 6 } : { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  mouse(row(from)!, "mousedown");
  for (let i = 1; i <= 4; i++) {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: a.x + ((b.x - a.x) * i) / 4, clientY: a.y + ((b.y - a.y) * i) / 4, bubbles: true }));
    await sleep(60);
  }
  if (drop) await dropOn(to);
}
/** يفلت المسحوب على صف (تحريك أخير إليه ثم إفلات في اللحظة نفسها، كي لا تسبقه حركة فأرة حقيقية). */
async function dropOn(to: string | null) {
  const target = (to === null ? tree() : row(to)!).getBoundingClientRect();
  const at = { clientX: target.left + target.width / 2, clientY: to === null ? target.bottom - 6 : target.top + target.height / 2, bubbles: true };
  window.dispatchEvent(new MouseEvent("mousemove", at));
  window.dispatchEvent(new MouseEvent("mouseup", at));
  await sleep(150);
}
const BASE = "مستكشف";

export const explorerTests: Test[] = [
  ["مستكشف 1: شجرة مشروع multi الملفات، فتح وطي بالسهم، إزاحة وخطوط إرشاد، وحفظ الحالة", async () => {
    await closeAllTabs();
    q("tree-collapse")!.click();
    await sleep(200);
    const top = ex().rows();
    check(top.every((r) => r.depth === 0), "بقيت مجلدات مفتوحة بعد «طيّ الكل»");
    check(top.findIndex((r) => !r.dir) > top.map((r) => r.dir).lastIndexOf(true), "المجلدات ليست قبل الملفات");
    await clickRow("multi");
    await waitFor("محتويات المجلد", () => paths().includes("multi/1_main.me"));
    await clickRow("multi/tools");
    await waitFor("المجلد الفرعي", () => paths().includes("multi/tools/geometry.me"));
    const dirRow = row("multi")!;
    const child = await reveal("multi/tools/geometry.me");
    check(dirRow.getAttribute("aria-expanded") === "true", "aria-expanded");
    // واجهة يسار-يمين: الإزاحة من اليسار، والابن أبعد عن الحافة اليسرى من أبيه
    const edge = tree().getBoundingClientRect().left;
    const iconLeft = (el: HTMLElement) => el.querySelector(".tree-icon")!.getBoundingClientRect().left - edge;
    check(iconLeft(child) > iconLeft(row("multi/tools")!) + 8 && iconLeft(row("multi/tools")!) > iconLeft(row("multi")!) + 8, "الإزاحة الهرمية ليست من اليسار");
    check(child.querySelectorAll(".tree-guide").length === 2, "خطوط الإرشاد");
    const guide = child.querySelector(".tree-guide")!.getBoundingClientRect();
    check(guide.right < child.querySelector(".tree-icon")!.getBoundingClientRect().left, "خط الإرشاد ليس يسار الأيقونة");
    // ملف ميم بشعار اللغة
    check(child.querySelector('.tree-icon[data-icon="meem"]')?.tagName === "IMG", "أيقونة ملف .me ليست شعار اللغة");
    // السهم: المطوي يشير يميناً (اتجاه القراءة)، والمفتوح للأسفل
    const arrow = (path: string) => getComputedStyle(row(path)!.querySelector(".tree-chevron svg")!).transform;
    const collapsed = ex().rows().find((r) => r.dir && !r.expanded);
    if (collapsed) {
      await reveal(collapsed.path);
      check(arrow(collapsed.path) === "none", `سهم المطوي: ${arrow(collapsed.path)}`);
    }
    check(/^matrix\([^,]+, 1, -1, /.test(arrow("multi")), `سهم المفتوح: ${arrow("multi")}`);
    await reveal("multi/tools/geometry.me");
    await shot("x1-tree");
    // الحالة تُحفظ للمشروع
    await waitFor("حفظ المجلدات المفتوحة", () => {
      const saved = hooks().settings()?.projects?.[project()]?.expanded ?? [];
      return saved.includes("multi") && saved.includes("multi/tools");
    }, 4000);
    // طيّ الأب يخفي ما تحته، وفتحه يعيد المجلد الفرعي مفتوحاً كما كان
    await clickRow("multi");
    check(!paths().some((p) => p.startsWith("multi/")), "الطي لم يُخفِ المحتويات");
    await shot("x1b-collapsed");
    await clickRow("multi");
    await waitFor("إعادة الفتح", () => paths().includes("multi/tools/geometry.me"));
    return `${ex().rows().length} صفاً`;
  }],

  ["مستكشف 2: نقرة تعاين (تبويب مائل يُستبدل)، نقر مزدوج يثبّت، والتعديل يثبّت", async () => {
    await closeAllTabs();
    await clickRow("a.me");
    await waitFor("معاينة ا", () => headerText().includes("a.me") && tabClass("a.me").includes("preview"));
    await clickRow("b.me");
    await waitFor("معاينة ب تحل محل ا", () => tabClass("b.me").includes("preview") && !q("tab-a.me"));
    check(hooks().tabs().tabs.length === 1 && !hooks().docs()["a.me"], "تبويب المعاينة السابق لم يُغلق");
    check(getComputedStyle(q("tab-b.me")!.querySelector(".editor-tab-name")!).fontStyle === "italic", "اسم تبويب المعاينة ليس مائلاً");
    mouse(row("b.me")!, "dblclick");
    await waitFor("التثبيت بالنقر المزدوج", () => q("tab-b.me") && !tabClass("b.me").includes("preview"));
    await clickRow("warning.me");
    await waitFor("معاينة بجانب المثبّت", () => tabClass("warning.me").includes("preview") && hooks().tabs().tabs.length === 2);
    await shot("x2a-preview-tab");
    await clickRow("arabic.me");
    await waitFor("replace almaayna", () => tabClass("arabic.me").includes("preview") && !q("tab-warning.me") && hooks().tabs().tabs.join() === "b.me,arabic.me");
    // النقر المزدوج على التبويب يثبّته
    mouse(q("tab-arabic.me")!, "dblclick");
    await waitFor("تثبيت من التبويب", () => !tabClass("arabic.me").includes("preview"));
    // التعديل في تبويب معاينة يثبّته
    await clickRow("warning.me");
    await waitFor("معاينة تحذير", () => tabClass("warning.me").includes("preview") && headerText().includes("warning.me"));
    const original = editorText();
    await setText(original + "// تعديل\n");
    await waitFor("التعديل يثبّت", () => !tabClass("warning.me").includes("preview") && tabClass("warning.me").includes("dirty"));
    await clickRow("a.me");
    await waitFor("معاينة جديدة والمعدَّل باقٍ", () => tabClass("a.me").includes("preview") && q("tab-warning.me") && hooks().tabs().tabs.length === 4);
    await shot("x2b-pinned-and-preview");
    // إغلاق تبويب فيه تعديلات يسأل
    q("tab-close-warning.me")!.click();
    await waitFor("سؤال الإغلاق", () => q("close-tab-modal"));
    q("close-tab-cancel")!.click();
    await sleep(100);
    check(q("tab-warning.me"), "الإلغاء أغلق التبويب");
    q("tab-warning.me")!.click();
    await waitFor("عرض تحذير", () => headerText().includes("warning.me"));
    await setText(original);
    await closeAllTabs();
  }],

  ["مستكشف 3: إنشاء وإعادة تسمية وحذف داخل الشجرة؛ التبويب يتبع الاسم ولا يضيع تعديل غير محفوظ", async () => {
    await closeAllTabs();
    q("tree-collapse")!.click();
    await sleep(150);
    tree().click();
    q("tree-new-folder")!.click();
    await waitFor("صف المجلد الجديد", () => q("tree-draft") && q("tree-input"));
    check(!q("modal-backdrop") && !document.querySelector(".modal"), "ظهرت نافذة منبثقة للتسمية");
    await typeName(BASE);
    await waitFor("المجلد على القرص وفي الشجرة", () => q(`dir-${BASE}`));
    check((await listed(BASE))?.length === 0, "المجلد لم يُنشأ على القرص");
    await reveal(BASE);
    q("tree-new-file")!.click();
    await waitFor("صف الملف الجديد داخل المجلد", () => q("tree-draft"));
    check(q("tree-draft")!.querySelectorAll(".tree-guide").length === 1, "صف الملف الجديد ليس داخل المجلد");
    await typeName("سيء/اسم.me", false);
    check(q("tree-input-error")!.textContent!.includes("not allowed"), "لا رسالة للرمز الممنوع");
    await shot("x3a-invalid-name");
    await typeName("جديد.me");
    await waitFor("فتح الملف الجديد", () => headerText().includes(`${BASE}/جديد.me`) && hooks().view());
    check((await disk(`${BASE}/جديد.me`)) === "" && !tabClass(`${BASE}/جديد.me`).includes("preview"), "الملف الجديد ليس على القرص أو فُتح معاينةً");
    // اسم موجود يُمنع
    await reveal(BASE);
    q("tree-new-file")!.click();
    await typeName("جديد.me", false);
    check(q("tree-input-error")!.textContent!.includes("already has an item"), "لم يُمنع الاسم الموجود");
    q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor("إلغاء", () => !q("tree-draft"));
    // إعادة تسمية بـ F2 وفي المحرر تعديل غير محفوظ: التبويب يتبع، والتعديل وسجل التراجع باقيان
    await setText('print("قبل التسمية")\n');
    await reveal(`${BASE}/جديد.me`);
    await treeKey("F2");
    const input = (await waitFor("حقل إعادة التسمية", () => q("tree-input"))) as HTMLInputElement;
    check(input.value === "جديد.me" && input.selectionStart === 0 && input.selectionEnd === 4, `التحديد المسبق: ${input.value} ${input.selectionStart}-${input.selectionEnd}`);
    await typeName("مُعاد تسميته.me");
    const renamed = `${BASE}/مُعاد تسميته.me`;
    await waitFor("التبويب يتبع الاسم الجديد", () => q(`tab-${renamed}`) && !q(`tab-${BASE}/جديد.me`) && headerText().includes(renamed));
    check(editorText() === 'print("قبل التسمية")\n' && tabClass(renamed).includes("dirty"), "ضاع التعديل غير المحفوظ عند إعادة التسمية");
    check((await listed(BASE))!.join() === "مُعاد تسميته.me" && (await disk(renamed)) === "", "القرص بعد إعادة التسمية");
    undo(hooks().view()!);
    await sleep(120);
    check(editorText() === "", "سجل التراجع لم يتبع الملف");
    await setText('print("بعد التسمية")\n');
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("الحفظ بالاسم الجديد", () => !tabClass(renamed).includes("dirty"));
    check((await disk(renamed)).includes("بعد التسمية") && !(await listed(BASE))!.includes("جديد.me"), "الحفظ لم يذهب للاسم الجديد");
    await shot("x3b-renamed");
    // الحذف بمفتاح Delete: تأكيد، ثم إلى السلة ويُغلق التبويب
    await setText('print("تعديل قبل الحذف")\n');
    await reveal(renamed);
    await treeKey("Delete");
    await waitFor("تأكيد الحذف", () => q("delete-modal"));
    check(q("delete-dirty")!.textContent!.includes("مُعاد تسميته.me"), "لا إنذار بالتعديلات غير المحفوظة");
    await shot("x3c-delete-confirm");
    q("delete-cancel")!.click();
    await sleep(120);
    check((await listed(BASE))!.includes("مُعاد تسميته.me") && q(`tab-${renamed}`), "الإلغاء حذف");
    await treeKey("Delete");
    (await waitFor("زر الحذف", () => q("delete-confirm"))).click();
    await waitFor("الحذف", () => !q("delete-modal") && !row(renamed) && !q(`tab-${renamed}`));
    check((await listed(BASE))!.length === 0, "الملف ما زال على القرص");
  }],

  ["مستكشف 4: النقل بالسحب والإفلات داخل المشروع، والتبويب المفتوح يتبع مساره", async () => {
    await invoke("tree_create", { path: `${BASE}/هدف`, dir: true });
    await invoke("tree_create", { path: `${BASE}/منقول.me`, dir: false });
    // لا تحديث يدوي: المراقبة تُظهر ما أُنشئ من خارج الشجرة
    await reveal(BASE);
    await waitFor("ظهور العناصر بالمراقبة", () => row(`${BASE}/هدف`) && row(`${BASE}/منقول.me`), 5000);
    mouse(row(`${BASE}/منقول.me`)!, "dblclick");
    await waitFor("فتح منقول", () => headerText().includes("منقول.me") && hooks().view());
    await setText('print("منقول")\n');
    await dragRow(`${BASE}/منقول.me`, `${BASE}/هدف`, false);
    const badge = await waitFor("شارة السحب", () => q("tree-drag"));
    check(!badge.className.includes("bad") && row(`${BASE}/هدف`)!.className.includes("drop"), "المجلد الهدف غير مميَّز");
    await shot("x4a-dragging");
    await dropOn(`${BASE}/هدف`);
    (await waitFor("تأكيد النقل", () => q("move-confirm"))).click();
    const moved = `${BASE}/هدف/منقول.me`;
    await waitFor("النقل", () => row(moved) && !row(`${BASE}/منقول.me`) && q(`tab-${moved}`) && headerText().includes(moved));
    check(editorText() === 'print("منقول")\n' && tabClass(moved).includes("dirty"), "ضاع التعديل غير المحفوظ عند النقل");
    check((await listed(`${BASE}/هدف`))!.join() === "منقول.me" && !(await listed(BASE))!.includes("منقول.me"), "القرص بعد النقل");
    await shot("x4b-moved");
    // مجلد إلى داخل نفسه: ممنوع، ولا سؤال
    await dragRow(`${BASE}/هدف`, moved, false);
    check((await waitFor("شارة المنع", () => q("tree-drag"))).className.includes("bad"), "السحب إلى داخل النفس لم يُمنع");
    await dropOn(moved);
    await sleep(100);
    check(!q("move-modal"), "سُئل عن نقل ممنوع");
    // إفلات بفأرة حقيقية (XTEST): من المجلد الفرعي إلى صف المجلد الأب (والصفان ظاهران)
    await invoke("tree_create", { path: `${BASE}/ثابت.me`, dir: false });
    await waitFor("row const", () => ex().rows().some((r) => r.path === `${BASE}/ثابت.me`), 5000);
    await reveal(BASE);
    await reveal(moved);
    const a = row(moved)!.getBoundingClientRect();
    const b = row(BASE)!.getBoundingClientRect();
    const box = tree().getBoundingClientRect();
    check(a.top >= box.top && a.bottom <= box.bottom && b.top >= box.top && b.bottom <= box.bottom, "صفّا السحب ليسا ظاهرين");
    const seen: string[] = [];
    const log = (e: MouseEvent) => { if (e.isTrusted && seen.length < 40) seen.push(`${e.type}@${e.clientX},${e.clientY}>${(e.target as HTMLElement).closest?.("[data-testid]")?.getAttribute("data-testid") ?? (e.target as HTMLElement).tagName}`); };
    for (const type of ["mousedown", "mousemove", "mouseup", "dragstart"]) window.addEventListener(type, log as EventListener, true);
    await report(`XDRAG ${Math.round(a.left + a.width / 2)} ${Math.round(a.top + a.height / 2)} ${Math.round(b.left + b.width / 2)} ${Math.round(b.top + b.height / 2)}`);
    const real = await waitFor("تأكيد النقل بالفأرة الحقيقية", () => q("move-confirm"), 8000).then((button) => { button.click(); return true; }, () => false);
    for (const type of ["mousedown", "mousemove", "mouseup", "dragstart"]) window.removeEventListener(type, log as EventListener, true);
    if (!real) return `السحب بفأرة حقيقية (XTEST) لم يصل؛ السحب بأحداث الفأرة نجح. الأحداث: ${seen.join(" ")} | الصف ${Math.round(a.top)}-${Math.round(a.bottom)} نافذة ${window.innerWidth}x${window.innerHeight}`;
    await waitFor("العودة إلى المجلد الأب", () => row(`${BASE}/منقول.me`) && q(`tab-${BASE}/منقول.me`));
    return "السحب بأحداث الفأرة وبفأرة حقيقية (XTEST)";
  }],

  ["مستكشف 5: القائمة السياقية، الملف الرئيسي المحفوظ للمشروع وتشغيله، وتشغيل ملف بعينه", async () => {
    await closeAllTabs();
    const main = "multi/1_main.me";
    await menuOn(main);
    for (const id of ["new-file", "new-folder", "open", "run", "set-main", "cut", "copy", "paste", "duplicate", "copy-path", "copy-relative", "reveal", "rename", "delete"]) {
      check(q(`menu-${id}`), `no bnd ${id} in list`);
    }
    check((q("menu-paste") as HTMLButtonElement).disabled, "اللصق مفعّل والحافظة فارغة");
    await shot("x5a-context-menu");
    await pick("set-main");
    await waitFor("علامة الملف الرئيسي", () => row(main)?.querySelector('[data-testid="tree-main"]'));
    check(hooks().settings()?.projects?.[project()]?.main_file === main, "الملف الرئيسي لم يُحفظ في إعدادات المشروع");
    // المعروض ملف آخر، وزر التشغيل يشغّل الرئيسي
    mouse(await reveal("b.me"), "dblclick");
    await waitFor("فتح ب", () => headerText().includes("b.me") && hooks().view());
    check(q("run")!.title.includes(main), `تلميح زر التشغيل: ${q("run")!.title}`);
    await showTerminal();
    await clear();
    q("run")!.click();
    await waitFor("تشغيل الملف الرئيسي", () => (screenText().includes(`meem ${main}`) || screenText().includes(`meem '${main}'`)), 8000);
    await sleep(400);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 30000);
    check(q("main-file")!.textContent!.includes("1_main.me"), "شريط الحالة لا يذكر الملف الرئيسي");
    await reveal(main);
    await shot("x5b-run-main-file");
    // تشغيل ملف بعينه من القائمة، والرئيسي باقٍ
    await clear();
    await menuOn("arabic.me");
    await pick("run");
    await waitFor("تشغيل هذا الملف", () => /meem '?arabic\.me'?/.test(screenText()), 8000);
    await sleep(400);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 30000);
    check(hooks().settings()?.projects?.[project()]?.main_file === main, "تشغيل ملف غيّر الملف الرئيسي");
    // نسخ المسار إلى حافظة النظام، والتكرار
    await menuOn(main);
    await pick("copy-relative");
    await sleep(300);
    check((await readText()) === main, `الحافظة: ${await readText()}`);
    await menuOn(main);
    await pick("copy-path");
    await sleep(300);
    check((await readText()) === `${project()}/${main}`, `المسار المطلق: ${await readText()}`);
    await menuOn(`${BASE}/ثابت.me`);
    await pick("duplicate");
    await waitFor("النسخة المكررة", () => row(`${BASE}/ثابت - copy.me`), 5000);
    // إلغاء الملف الرئيسي: الزر يعود للملف المعروض
    await menuOn(main);
    await pick("unset-main");
    await waitFor("زوال العلامة", () => !document.querySelector('[data-testid="tree-main"]'));
    check(hooks().settings()?.projects?.[project()]?.main_file === null && q("run")!.title.includes("b.me"), "الإلغاء لم يُحفظ");
  }],

  ["مستكشف 6: تغيير الملفات من الطرفية يظهر في الشجرة والتبويبات دون تحديث", async () => {
    await closeAllTabs();
    q("tree-collapse")!.click();
    await sleep(150);
    await reveal(BASE);
    await clickRow(`${BASE}/هدف`);
    await showTerminal();
    await clear();
    await send(`touch '${BASE}/من الطرفية.me' && mkdir -p ${BASE}/مجلد_طرفية\r`);
    await waitFor("ظهور ما أنشأته الطرفية", () => row(`${BASE}/من الطرفية.me`) && row(`${BASE}/مجلد_طرفية`), 5000);
    mouse(row(`${BASE}/من الطرفية.me`)!, "dblclick");
    await waitFor("فتحه", () => headerText().includes("من الطرفية.me") && hooks().view());
    await send(`echo 'print(7)' > '${BASE}/من الطرفية.me'\r`);
    await waitFor("المحرر يأخذ محتوى القرص الجديد", () => editorText().includes("print(7)"), 5000);
    check(!tabClass(`${BASE}/من الطرفية.me`).includes("dirty"), "الملف المحمَّل من القرص معلَّم غير محفوظ");
    // تعديل غير محفوظ في المحرر لا يُمسّ حين يتغير القرص
    await setText("// في المحرر\n");
    await send(`echo 'print(8)' > '${BASE}/من الطرفية.me'\r`);
    await sleep(1500);
    check(editorText() === "// في المحرر\n", "تغيّر القرص محا تعديلاً غير محفوظ");
    // حذف الملف المفتوح من الطرفية: يختفي من الشجرة، وتبويبه يبقى بمحتواه معلَّماً
    await send(`rm '${BASE}/من الطرفية.me' && mv ${BASE}/مجلد_طرفية ${BASE}/مجلد_آخر\r`);
    await waitFor("اختفاء المحذوف وظهور المنقول", () => !row(`${BASE}/من الطرفية.me`) && row(`${BASE}/مجلد_آخر`) && !row(`${BASE}/مجلد_طرفية`), 5000);
    await waitFor("تعليم التبويب", () => tabClass(`${BASE}/من الطرفية.me`).includes("missing"), 5000);
    check(editorText() === "// في المحرر\n", "ضاع محتوى التبويب بعد حذف ملفه");
    await shot("x6-terminal-changes");
    await closeAllTabs();
  }],

  ["مستكشف 7: مجلد بآلاف الملفات، تحميل كسول وتمرير بلا تجمّد", async () => {
    await showTerminal();
    await clear();
    await send(`mkdir -p ${BASE}/كبير && (cd ${BASE}/كبير && touch ملف_{1..5000}.me) && echo تم-الإنشاء\r`);
    await waitFor("إنشاء الملفات", () => /^تم-الإنشاء$/m.test(screenText()), 30000);
    await reveal(BASE);
    const big = await waitFor("صف المجلد الكبير", () => row(`${BASE}/كبير`), 5000);
    check(!paths().some((p) => p.startsWith(`${BASE}/كبير/`)), "محتويات المجلد حُمّلت قبل فتحه");
    const started = performance.now();
    mouse(big, "click");
    await waitFor("تحميل 5000 ملف", () => ex().rows().length > 5000, 15000);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const loadMs = performance.now() - started;
    const drawn = () => document.querySelectorAll('[data-testid="file-tree"] .tree-row').length;
    check(drawn() < 120, `صفوف مرسومة: ${drawn()}`);
    // تمرير على مراحل مع قياس أطول إطار
    let worst = 0;
    const list = tree();
    const total = list.scrollHeight;
    for (let i = 1; i <= 60; i++) {
      const t = performance.now();
      list.scrollTop = (total * i) / 60;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      worst = Math.max(worst, performance.now() - t);
    }
    await waitFor("آخر ملف مرسوم", () => q(`file-${BASE}/كبير/ملف_5000.me`), 3000);
    check(drawn() < 120, `صفوف مرسومة بعد التمرير: ${drawn()}`);
    check(worst < 250, `أطول إطار أثناء التمرير ${worst.toFixed(0)}ms`);
    await shot("x7-thousands");
    // الترتيب بقيمة الأرقام، والتنقل بالمفاتيح داخل القائمة الطويلة
    const names = ex().rows().filter((r) => r.path.startsWith(`${BASE}/كبير/`)).map((r) => r.name);
    check(names[0] === "ملف_1.me" && names[1] === "ملف_2.me" && names[9] === "ملف_10.me" && names[4999] === "ملف_5000.me", `الترتيب: ${names.slice(0, 3)}`);
    await treeKey("Home");
    await waitFor("العودة لأول الشجرة", () => list.scrollTop === 0);
    // البحث السريع يجد من المجلد الكبير
    const filter = q("tree-filter") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "ملف_4999");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor("نتيجة البحث", () => q(`found-${BASE}/كبير/ملف_4999.me`), 5000);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor("عودة الشجرة", () => q("file-tree"));
    await clickRow(`${BASE}/كبير`);
    await invoke("tree_delete", { paths: [`${BASE}/كبير`] });
    await waitFor("زوال المجلد الكبير", () => !row(`${BASE}/كبير`), 8000);
    return `fth folder 5000 file: ${loadMs.toFixed(0)}ms, rows mrswma ${drawn()}, atwl itar in passing ${worst.toFixed(0)}ms`;
  }],

  ["مستكشف 8: أسماء عربية ومختلطة معزولة الاتجاه، وأيقونات حسب النوع", async () => {
    const names = ["تقرير final (2).me", "main.me", "10_ماسي.me", "2_ماسي.me", "README.md", "بيانات.in", "اسم عربي طويل فيه مسافات.me"];
    await invoke("tree_create", { path: `${BASE}/اسماء`, dir: true });
    for (const name of names) await invoke("tree_create", { path: `${BASE}/اسماء/${name}`, dir: false });
    await reveal(`${BASE}/اسماء/main.me`);
    await waitFor("صفوف الأسماء", () => names.every((n) => ex().rows().some((r) => r.path === `${BASE}/اسماء/${n}`)), 5000);
    for (const name of names) {
      const el = await reveal(`${BASE}/اسماء/${name}`);
      const bdi = el.querySelector("bdi")!;
      check(bdi.textContent === name && getComputedStyle(bdi).unicodeBidi === "isolate", `azl dir in «${name}»`);
    }
    const order = ex().rows().filter((r) => r.path.startsWith(`${BASE}/اسماء/`)).map((r) => r.name);
    check(order.indexOf("2_ماسي.me") < order.indexOf("10_ماسي.me"), `ترتيب الأرقام: ${order}`);
    // الاسم اللاتيني يُقرأ يساراً-يميناً وهو ملاصق للأيقونة من جهة اليمين
    const latin = (await reveal(`${BASE}/اسماء/main.me`)).querySelector("bdi")!;
    const range = document.createRange();
    range.setStart(latin.firstChild!, 0);
    range.setEnd(latin.firstChild!, 1);
    const m = range.getBoundingClientRect();
    range.setStart(latin.firstChild!, 3);
    range.setEnd(latin.firstChild!, 4);
    check(m.left < range.getBoundingClientRect().left, "الاسم اللاتيني معكوس");
    await reveal(`${BASE}/اسماء/README.md`);
    await shot("x8-names");
    return order.join(" | ");
  }],

  ["مستكشف 9: التحديد المتعدد بـ Ctrl و Shift، الأسهم حسب اتجاه الواجهة، ونسخ وقص ولصق بالمفاتيح", async () => {
    await closeAllTabs();
    const dir = `${BASE}/اسماء`;
    await reveal(`${dir}/main.me`);
    const inDir = ex().rows().filter((r) => r.path.startsWith(`${dir}/`)).map((r) => r.path);
    await clickRow(inDir[0]);
    check(selectedCount() === 1, "نقرة واحدة");
    await clickRow(inDir[2], { ctrlKey: true });
    check(selectedCount() === 2 && !row(inDir[1])!.className.includes("selected"), "Ctrl+نقرة");
    await clickRow(inDir[4], { shiftKey: true });
    check(selectedCount() === 3 && row(inDir[3])!.className.includes("selected"), `Shift+نقرة: ${selectedCount()}`);
    await shot("x9-multi-select");
    check(hooks().active() === inDir[0], "Ctrl/Shift فتحا ملفاً");
    // الأسهم: واجهة يسار-يمين، الأيمن يفتح والأيسر يطوي
    await reveal(`${BASE}/هدف`);
    const open = () => ex().rows().find((r) => r.path === `${BASE}/هدف`)!.expanded;
    if (open()) await treeKey("ArrowLeft");
    check(!open(), "الأيسر لم يطوِ");
    await treeKey("ArrowRight");
    await waitFor("الأيمن يفتح", open);
    await treeKey("ArrowLeft");
    check(!open(), "الأيسر لم يطوِ بعد الفتح");
    await treeKey("ArrowLeft");
    check(row(BASE)!.className.includes("focused"), "الأيسر على مطوي لم يصعد للأب");
    await treeKey("ArrowDown");
    await treeKey("ArrowDown");
    await treeKey("ArrowUp");
    const second = ex().rows()[ex().rows().findIndex((r) => r.path === BASE) + 1].path;
    check(row(second)!.className.includes("focused"), "الأسهم لأعلى وأسفل");
    // Enter يفتح مثبّتاً
    await reveal(`${dir}/main.me`);
    await treeKey("Enter");
    await waitFor("Enter يفتح", () => headerText().includes("main.me") && !tabClass(`${dir}/main.me`).includes("preview"));
    // نسخ ولصق في مجلد آخر، ثم قص ولصق (المفاتيح بموضعها، فتعمل والتخطيط عربي)
    await reveal(`${dir}/main.me`);
    await treeKey("ؤ", { ctrlKey: true, code: "KeyC" });
    await reveal(`${BASE}/هدف`);
    await treeKey("ر", { ctrlKey: true, code: "KeyV" });
    await waitFor("اللصق نسخةً", () => row(`${BASE}/هدف/main.me`) && row(`${dir}/main.me`), 5000);
    await reveal(`${BASE}/هدف/main.me`);
    await treeKey("ء", { ctrlKey: true, code: "KeyX" });
    check(row(`${BASE}/هدف/main.me`)!.className.includes("cut"), "المقصوص غير مميَّز");
    await reveal(`${BASE}/مجلد_آخر`);
    await treeKey("ر", { ctrlKey: true, code: "KeyV" });
    await waitFor("اللصق نقلاً", () => row(`${BASE}/مجلد_آخر/main.me`) && !row(`${BASE}/هدف/main.me`), 5000);
    // لصق نسخة حيث يوجد الاسم: اسم جديد لا استبدال
    await reveal(`${dir}/main.me`);
    await treeKey("ؤ", { ctrlKey: true, code: "KeyC" });
    await treeKey("ر", { ctrlKey: true, code: "KeyV" });
    await waitFor("نسخة باسم جديد", () => row(`${dir}/main - copy.me`), 5000);
  }],

  ["مستكشف 10: الملفات المخفية، البحث السريع، والروابط الرمزية لا تُخرج من المشروع", async () => {
    await invoke("tree_create", { path: `${BASE}/.مخفي`, dir: false });
    await showTerminal();
    await clear();
    await send(`ln -s /etc ${BASE}/رابط_خارجي && echo تم-الرابط\r`);
    await waitFor("إنشاء الرابط", () => /^تم-الرابط$/m.test(screenText()), 8000);
    await reveal(BASE);
    await waitFor("صف الرابط", () => row(`${BASE}/رابط_خارجي`), 5000);
    check(!row(`${BASE}/.مخفي`), "الملف المخفي ظاهر افتراضياً");
    q("tree-hidden")!.click();
    await waitFor("إظهار المخفي", () => row(`${BASE}/.مخفي`), 5000);
    await waitFor("حفظ الخيار", () => hooks().settings()?.projects?.[project()]?.show_hidden === true, 4000);
    q("tree-hidden")!.click();
    await waitFor("إخفاؤه", () => !row(`${BASE}/.مخفي`), 5000);
    // رابط رمزي إلى خارج المشروع: لا يُسرد ما وراءه ولا يُقرأ ولا يُكتب عبره
    mouse(row(`${BASE}/رابط_خارجي`)!, "click");
    await sleep(600);
    check(!paths().some((p) => p.startsWith(`${BASE}/رابط_خارجي/`)), "سُرد ما وراء رابط خارجي");
    for (const [command, args] of [
      ["tree_list", { dir: `${BASE}/رابط_خارجي`, hidden: true }], ["read_file", { name: `${BASE}/رابط_خارجي/hostname` }],
      ["tree_create", { path: `${BASE}/رابط_خارجي/جديد.me`, dir: false }], ["tree_rename", { from: `${BASE}/ثابت.me`, to: `${BASE}/رابط_خارجي/ثابت.me` }],
      ["save_file", { name: `${BASE}/رابط_خارجي/س.me`, content: "x", expectedStamp: null, force: true }],
    ] as [string, Record<string, unknown>][]) {
      check(await invoke(command, args).then(() => false, () => true), `عبر الرابط: قُبل ${command}`);
    }
    document.querySelectorAll<HTMLElement>(".notice .terminal-close").forEach((b) => b.click());
    // البحث السريع يجد ملفاً في مجلد لم يُفتح
    q("tree-collapse")!.click();
    const filter = q("tree-filter") as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "geomet");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    const hit = await waitFor("نتيجة البحث", () => q("found-multi/tools/geometry.me"), 5000);
    await shot("x10-filter");
    hit.click();
    await waitFor("فتح النتيجة", () => headerText().includes("geometry.me"));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
    // الملف المعروض يُكشف في الشجرة بعد العودة إليها
    await waitFor("عودة الشجرة", () => q("file-tree"));
    // تنظيف: حذف مجلد الاختبار كله من الشجرة (إلى السلة)
    await closeAllTabs();
    await reveal(BASE);
    await treeKey("Delete");
    (await waitFor("زر الحذف", () => q("delete-confirm"))).click();
    await waitFor("حذف مجلد الاختبار", () => !row(BASE) && !q("delete-modal"), 8000);
    check((await listed(BASE)) === null, "مجلد الاختبار ما زال على القرص");
    q("tree-collapse")!.click();
  }],
];

/** تشغيل هذه الحالات وحدها (tests/e2e/run.sh --explorer). */
export async function explorerOnly() {
  let failed = 0;
  for (const [name, body] of explorerTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      failed++;
      const shown = paths().filter((p) => !p.includes("/")).join(" ");
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)} [إشعار=${q("notice")?.textContent ?? ""}] [الجذر=${shown}] [مرسوم=${document.querySelectorAll(".tree-row").length} تمرير=${tree()?.scrollTop}]`);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await sleep(400);
    }
  }
  await report(`NOTE مستكشف: فشل ${failed} من ${explorerTests.length}`);
  await report("DONE-NOMEEM");
}
