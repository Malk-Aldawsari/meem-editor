// عرض التشخيصات: ملف فيه عشرون خطأً. يقيس ما تأخذه المشاكل من مساحة ويلتقط اللقطات (tests/e2e/run.sh --problems).
import { invoke } from "@tauri-apps/api/core";
import { Test, check, q, report, shot, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void> }
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const height = (selector: string) => Math.round(document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0);

const view = () => (window as unknown as { __mce: { view: () => import("@codemirror/view").EditorView | null } }).__mce.view()!;
let original = "";
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')];

export const problemTests: Test[] = [
  ["عشرون خطأً: سطر واحد لكل مشكلة، قائمة صغيرة تُسحب وتُطوى، والمحرر لا يُضغط", async () => {
    await hooks().openFile("twenty.me");
    await waitFor("فحص الملف", () => q("problems")?.getAttribute("data-errors") === "20", 30000);
    const before = height(".editor-area");
    // داخل المحرر: خط تحت النص ومؤشر في الهامش، ولا نص للرسالة في الصفحة
    await waitFor("علامات المحرر", () => document.querySelectorAll(".cm-lintRange-error").length >= 3 && document.querySelectorAll(".cm-lint-marker-error").length >= 3, 5000);
    check(!document.querySelector(".cm-tooltip-lint") && !document.querySelector(".cm-content")!.textContent!.includes("is not defined in this scope"), "message zahra in freed no2 pass");
    await shot("p1-editor-marks");
    q("problems")!.click();
    const panel = await waitFor("list almshakl", () => q("problems-panel"));
    await sleep(300);
    const rowHeights = rows().map((r) => Math.round(r.getBoundingClientRect().height));
    const summary = `freed ${before}px ← ${height(".editor-area")}px with list (${height('[data-testid="problems-panel"]')}px), ` +
      `صفوف ${rows().length}، ارتفاع الصف ${Math.min(...rowHeights)}–${Math.max(...rowHeights)}px`;
    check(rows().length === 20 && Math.max(...rowHeights) <= 24, `الصف ليس سطراً واحداً: ${summary}`);
    check(height('[data-testid="problems-panel"]') <= 110 && height(".editor-area") >= 140, `المساحة: ${summary}`);
    // النص مقتطع بـ «…» لا ملتف، والكامل في التلميح
    const text = rows()[0].querySelector<HTMLElement>(".problem-text")!;
    check(text.scrollWidth > text.clientWidth && getComputedStyle(text).textOverflow === "ellipsis", "النص الطويل لم يُقتطع");
    check(rows()[0].querySelector<HTMLElement>(".problem-main")!.title.includes("is not defined in this scope") && rows()[0].textContent!.includes("twenty.me:3:10"), "التلميح أو الموضع");
    check(panel.scrollWidth <= panel.clientWidth + 1, "القائمة تتمرر أفقياً");
    await shot("p2-problems-panel");
    // التفاصيل عند النقر: النص كاملاً، السطر المصدري وموضع الخطأ، والتلميح. والنقر ينقل المؤشر
    rows()[4].querySelector<HTMLElement>(".problem-main")!.click();
    const details = await waitFor("التفاصيل", () => q("problem-details"));
    check(details.textContent!.includes("hint:") && details.querySelector("mark")!.textContent!.startsWith("undefined_variable_5_"), details.textContent!);
    check(view().state.doc.lineAt(view().state.selection.main.head).number === 7, "النقر لم ينقل المؤشر إلى السطر");
    await shot("p3-details-on-click");
    // السحب يكبّرها، والمحرر يحتفظ بحدّه الأدنى؛ والطي يبقي شريطها فقط
    const dragFrom = height('[data-testid="problems-panel"]');
    const splitter = q("problems-splitter")!.getBoundingClientRect();
    q("problems-splitter")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: splitter.left + 50, clientY: splitter.top + 2 }));
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: splitter.left + 50, clientY: splitter.top - 400 }));
    window.dispatchEvent(new MouseEvent("mouseup", {}));
    await sleep(250);
    check(height('[data-testid="problems-panel"]') >= dragFrom && height(".editor-area") >= 140, `بعد السحب: القائمة ${height('[data-testid="problems-panel"]')} والمحرر ${height(".editor-area")}`);
    q("problems-collapse")!.click();
    await sleep(200);
    check(height('[data-testid="problems-panel"]') <= 34 && !q("problems-list"), `الطي: ${height('[data-testid="problems-panel"]')}`);
    await shot("p4-collapsed");
    q("problems-collapse")!.click();
    return summary;
  }],

  ["مشاكل كثيرة ومتكررة: المتكرر صف واحد بعدّاد، والمعروض محدود مع «عرض الكل»", async () => {
    original = view().state.doc.toString();
    const lines = ["x = 1"];
    for (let i = 1; i <= 60; i++) lines.push(`print(x + unknown_${i})`);
    for (let i = 0; i < 5; i++) lines.push("print(x + repeated)");
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: `${lines.join("\n")}\n` } });
    await waitFor("فحص 65 خطأً", () => q("problems")?.getAttribute("data-errors") === "65", 30000);
    await waitFor("الصفوف المحدودة", () => rows().length === 50 && q("problems-show-all"), 5000);
    check(q("problems-title")!.textContent!.includes("65") && q("problems-title")!.textContent!.includes("61 rows"), q("problems-title")!.textContent!);
    check(q("problems-show-all")!.textContent!.includes("61"), q("problems-show-all")!.textContent!);
    q("problems-list")!.scrollTop = 99999;
    await shot("p5-limited-show-all");
    q("problems-show-all")!.click();
    await waitFor("كل الصفوف", () => rows().length === 61 && !q("problems-show-all"));
    const repeated = rows().find((r) => r.getAttribute("data-count") === "5")!;
    check(repeated && repeated.textContent!.includes("×5") && repeated.textContent!.includes("'repeated'"), "المتكرر لم يُجمع");
    repeated.querySelector<HTMLElement>(".problem-main")!.click();
    await waitFor("مواضع المتكرر", () => document.querySelectorAll('[data-testid="problem-position"]').length === 5);
    q("problems-list")!.scrollTop = 99999;
    await shot("p6-grouped");
    [...document.querySelectorAll<HTMLElement>('[data-testid="problem-position"]')][4].click();
    await sleep(200);
    check(view().state.doc.lineAt(view().state.selection.main.head).number === 66, "موضع المتكرر لم ينقل المؤشر");
  }],

  ["داخل المحرر: الرسالة الكاملة عند المرور بالفأرة فقط، في تلميح محدود الحجم", async () => {
    // ملف العشرين خطأً من جديد (نظيفاً من تعديل الحالة السابقة)، والمؤشر في أوله
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: original }, selection: { anchor: 0 }, scrollIntoView: true });
    await waitFor("فحص الملف", () => q("problems")?.getAttribute("data-errors") === "20", 30000);
    q("problems-collapse")!.click();
    await sleep(400);
    check(!document.querySelector(".cm-tooltip-lint"), "تلميح الخطأ ظاهر بلا مرور");
    const pos = view().state.doc.toString().indexOf("undefined_variable_1_") + 3;
    const coords = view().coordsAtPos(pos)!;
    view().contentDOM.dispatchEvent(new MouseEvent("mousemove", { clientX: (coords.left + coords.right) / 2, clientY: (coords.top + coords.bottom) / 2, bubbles: true }));
    const tip = await waitFor("تلميح الخطأ عند المرور", () => document.querySelector<HTMLElement>(".cm-tooltip-lint"), 5000);
    const box = tip.getBoundingClientRect();
    check(tip.textContent!.includes("is not defined in this scope") && tip.textContent!.includes("hint:"), tip.textContent!);
    check(box.width <= 462 && box.height <= window.innerHeight * 0.4, `حجم التلميح ${box.width}×${box.height}`);
    await shot("p7-hover-in-editor");
    return `التلميح ${Math.round(box.width)}×${Math.round(box.height)}px`;
  }],

  ["الصيغة القديمة منذ 0.8.0: خطأ عادي بمعرّفه، بلا وسم «مهجورة» ولا علامة مميّزة، ولا --deny-deprecated في الخيارات", async () => {
    // «..» لوصل النصوص كانت مهجورة قبل 0.8.0، والحقل بلا نوع والقائمة الفارغة بلا نوع صارت أخطاء ترجمة بمعرّفاتها
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: 'q = []\nprint(q)\n' }, selection: { anchor: 0 } });
    await waitFor("فحص الملف", () => q("problems")?.getAttribute("data-errors") === "1", 30000);
    if (!q("problems-list")) q("problems-collapse")!.click();
    const row = await waitFor("صف الصيغة القديمة", () => rows()[0], 5000);
    check(row.className.includes("problem-error") && row.getAttribute("data-id") === "E0398", `${row.className} ${row.getAttribute("data-id")} ${row.textContent}`);
    check(!row.querySelector(".problem-tag") && !q("problems-deprecated") && !document.querySelector(".cm-lint-deprecated"), "واجهة المهجور ما زالت");
    row.querySelector<HTMLElement>(".problem-main")!.click();
    const details = await waitFor("التفاصيل", () => q("problem-details"));
    check(details.textContent!.includes("E0398") && details.textContent!.includes("--fix"), details.textContent!);
    await shot("p8-old-form-error");
    const options = await invoke<{ options: { flag: string }[] }>("compiler_options");
    check(!options.options.some((o) => o.flag === "--deny-deprecated"), `خيارات التشغيل: ${options.options.map((o) => o.flag)}`);
    return details.textContent!.slice(0, 120);
  }],
];

export async function problemsOnly() {
  for (const [name, body] of problemTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)}`);
    }
  }
  await report("DONE-NOMEEM");
}
