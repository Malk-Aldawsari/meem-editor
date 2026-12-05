// التقاط الأعطال (tests/e2e/run.sh --crash): مرحلتان على الإعدادات والبيانات نفسها.
//   crash1: عطل مقصود في خيط (يُكتب في السجل والمحرر يبقى)، وخطأ في الواجهة (يُكتب في السجل)، ثم إنهاء العملية فجأة.
//   crash2: البدء التالي يعرض «أُغلق المحرر على نحو غير متوقع» بزرّي فتح مجلد السجل ونسخ مساره، والسجل فيه ما سبق.
// واستعادة ما لم يُحفظ: crash1 يعدّل ثلاثة ملفات (في مجلد بمسار عربي ومعه إدخاله الجاهز، وكبير نحو 5 م.ب، وآخر يحذفه run.sh بين
// المرحلتين) ولا يحفظها، فتُنسخ عند فقدان التركيز وبالمؤقت الدوري؛ crash2 يعرض «استعادة العمل غير المحفوظ؟» لكل منها.
import { invoke } from "@tauri-apps/api/core";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { check, q, report, shot, sleep, waitFor } from "./terminal";
import { editorText, hooks, openFile, setEditorText } from "./scenario";
import type { RecoveryEntry } from "../types";

const DATA = import.meta.env.VITE_E2E_DATA as string;
const tail = () => invoke<string[]>("crash_log_tail", { lines: 80 }).then((l) => l.join("\n"));
const openLog = () => invoke<{ content: string }>("read_file", { name: ".open-log" }).then((f) => f.content, () => "");

type Step = [name: string, body: () => Promise<string | void>];

export const ARABIC = "مجلد عربي/فرعي/ملف تجربة.me";
export const LARGE = "كبير.me";
export const DELETED = "سيُحذف.me";
const ARABIC_TEXT = "// نسخة الاستعادة\nprint(\"مستعاد\")\n";
const MARK = "// تعديل لم يُحفظ\n";
const INPUT_TEXT = "أحمد\n٣\n";
type DocLike = { input: string; savedInput: string };
const openDoc = (name: string) => (window as unknown as { __mce: { docs: () => Record<string, DocLike> } }).__mce.docs()[name];
const copies = () => invoke<RecoveryEntry[]>("recovery_list");
const copyNames = async () => (await copies()).map((c) => c.name);
async function waitCopies(what: string, probe: (names: string[]) => boolean, timeoutMs: number) {
  const start = Date.now();
  for (;;) {
    const names = await copyNames();
    if (probe(names)) return Date.now() - start;
    if (Date.now() - start > timeoutMs) throw new Error(`انتهت مهلة انتظار: ${what} (النسخ: ${names.join("، ") || "لا شيء"})`);
    await sleep(200);
  }
}
/** يُدرج نصاً في أول المحرر (لا يُستبدل الملف الكبير كله). */
function insertAtStart(text: string) {
  hooks().view()!.dispatch({ changes: { from: 0, insert: text } });
}

const RECOVERY1: Step[] = [
  ["استعادة 1: ملفان معدّلان غير محفوظين يُنسخان عند فقدان النافذة التركيز (مسار عربي متداخل، وملف سيُحذف)", async () => {
    check((await copyNames()).length === 0, "copy before ay tadyl");
    await openFile(ARABIC);
    await setEditorText(ARABIC_TEXT);
    // و«إدخال جاهز» معدّل لا يُحفظ (نافذة الإدخال الجاهز ثم «إغلاق»)
    q("preset-toggle")!.click();
    const area = await waitFor("نافذة الإدخال الجاهز", () => q("preset-text") as HTMLTextAreaElement | null, 3000);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, INPUT_TEXT);
    area.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(100);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق نافذة الإدخال", () => !q("preset-modal"), 3000);
    check(openDoc(ARABIC)?.input === INPUT_TEXT && openDoc(ARABIC)?.savedInput === "", "الإدخال المعدّل في المحرر");
    await openFile(DELETED);
    // محرر التبويب يتبدّل بعد العنوان بلحظة: يُعدَّل حين يعرض المحرر نص الملف نفسه
    await waitFor("محرر الملف الذي سيُحذف", () => editorText().includes("سيُحذف"), 3000);
    insertAtStart(MARK);
    await waitFor("الملف معدّل", () => openDoc(DELETED) !== undefined && editorText().startsWith(MARK), 3000);
    await sleep(100);
    window.dispatchEvent(new Event("blur"));
    const took = await waitCopies("copy at fqdan altrkyz", (n) => n.includes(ARABIC) && n.includes(DELETED), 3000);
    const entries = await copies();
    check(entries.find((c) => c.name === ARABIC)?.has_input === true, "الإدخال الجاهز لم يُنسخ");
    check(entries.find((c) => c.name === DELETED)?.has_input === false, "إدخال في نسخة ملف لم يُعدَّل إدخاله");
    return `بعد ${took} مللي ثانية، ومعها الإدخال الجاهز`;
  }],
  ["استعادة 2: الملف الكبير يُنسخ بالمؤقت الدوري (نحو 10 ثوانٍ) كاملاً", async () => {
    await openFile(LARGE);
    const size = editorText().length;
    check(size > 2_500_000, `حجم الملف الكبير ${size}`);
    insertAtStart(MARK);
    const took = await waitCopies("copy dwry", (n) => n.includes(LARGE), 13000);
    const entry = (await copies()).find((c) => c.name === LARGE)!;
    check(entry.bytes === new TextEncoder().encode(editorText()).length, `حجم النسخة ${entry.bytes}`);
    return `بعد ${(took / 1000).toFixed(1)} ث، ${(entry.bytes / 1024 / 1024).toFixed(1)} م.ب`;
  }],
  ["استعادة 3: الحفظ يحذف نسخة الملف", async () => {
    await openFile("a.me");
    insertAtStart(MARK);
    await sleep(100);
    window.dispatchEvent(new Event("blur"));
    await waitCopies("نسخة a.me", (n) => n.includes("a.me"), 3000);
    q("save")!.click();
    await waitCopies("حذف نسخة a.me بعد الحفظ", (n) => !n.includes("a.me"), 3000);
    check((await copyNames()).length === 3, `النسخ الباقية: ${(await copyNames()).join("، ")}`);
  }],
];

const RECOVERY2: Step[] = [
  ["استعادة 4: «استعادة العمل غير المحفوظ؟» لكل ملف، والمحتوى يعود غير محفوظ (والقرص لم يُمسّ)", async () => {
    const restored: string[] = [];
    for (let i = 0; i < 3; i++) {
      const modal = await waitFor("نافذة الاستعادة", () => q("recovery-modal"), 8000);
      check(modal.textContent!.includes("Recover unsaved work?"), modal.textContent!);
      const name = q("recovery-name")!.textContent!;
      if (name === DELETED) check(modal.textContent!.includes("no longer in the project"), "تنبيه الملف المحذوف");
      check(Boolean(q("recovery-has-input")) === (name === ARABIC), `line2 alidkhal aljahz in nafdha ${name}`);
      if (i === 0) await shot("c2-recovery-dialog");
      q("recovery-restore")!.click();
      await waitFor(`تبويب ${name}`, () => q(`tab-${name}`), 15000);
      restored.push(name);
    }
    check(!q("recovery-modal"), "نافذة رابعة");
    check([ARABIC, LARGE, DELETED].every((n) => restored.includes(n)), `المستعاد: ${restored.join("، ")}`);
    const disk = async (name: string) => (await invoke<{ content: string }>("read_file", { name })).content;
    await openFile(ARABIC);
    check(editorText() === ARABIC_TEXT, `deref ${ARABIC}: ${editorText().slice(0, 80)}`);
    check((await disk(ARABIC)) !== ARABIC_TEXT, "الاستعادة حفظت الملف");
    check(openDoc(ARABIC)?.input === INPUT_TEXT, `الإدخال المستعاد: ${JSON.stringify(openDoc(ARABIC)?.input)}`);
    const diskInput = (await invoke<{ input: string | null }>("read_file", { name: ARABIC })).input ?? "";
    check(diskInput === "" && openDoc(ARABIC)?.savedInput === "", `ملف .in على القرص: ${JSON.stringify(diskInput)}`);
    await openFile(LARGE);
    check(editorText().startsWith(MARK) && editorText().length > 2_500_000, `الملف الكبير: ${editorText().length}`);
    q(`tab-${DELETED}`)!.click();
    await waitFor(`عرض ${DELETED}`, () => editorText().startsWith(MARK), 5000);
    check(q("save") instanceof HTMLButtonElement && !(q("save") as HTMLButtonElement).disabled, "الملف المستعاد غير محفوظ");
    return restored.join("، ");
  }],
  ["استعادة 5: الحفظ والتخلي يحذفان النسخ، والإغلاق السليم يفرّغ المجلد", async () => {
    // المحذوف يُحفظ (يُعاد إنشاؤه)، والآخران يُغلقان دون حفظ
    q("save")!.click();
    await waitCopies(`حذف نسخة ${DELETED}`, (n) => !n.includes(DELETED), 4000);
    check((await invoke<{ content: string }>("read_file", { name: DELETED })).content.startsWith(MARK), "لم يُعَد إنشاء الملف");
    for (const name of [ARABIC, LARGE]) {
      q(`tab-close-${name}`)!.click();
      (await waitFor("نافذة إغلاق التبويب", () => q("close-tab-discard"), 4000)).click();
      await waitFor(`إغلاق ${name}`, () => !q(`tab-${name}`), 4000);
    }
    await waitCopies("حذف النسخ بعد التخلي", (n) => n.length === 0, 4000);
    // نسخة لا يحذفها إلا الإغلاق السليم (يتحقق منها run.sh بعد خروج المحرر)
    await invoke("recovery_save", { name: "a.me", content: "نسخة يحذفها الإغلاق السليم" });
    check((await copyNames()).includes("a.me"), "نسخة الإغلاق");
  }],
];

async function run(steps: Step[]) {
  for (const [name, body] of steps) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)}`);
    }
  }
}

export async function crashPhase1(extra: Step[] = []) {
  await run([
    ["عطل مقصود (المرحلة 1): panic في خيط يُكتب في السجل بموضعه والمحرر يبقى، وخطأ الواجهة كذلك", async () => {
      await invoke("debug_crash", { kind: "thread-panic" });
      setTimeout(() => { throw new Error("deliberate error in the interface"); }, 0);
      await sleep(800);
      const log = await tail();
      check(/\[crash\] \[Rust\] panic in thread "test" at src\/crashlog\.rs:\d+:\d+: deliberate crash in a thread/.test(log), log.slice(-600));
      check(/\[crash\] \[interface\] (Error: )?deliberate error in the interface/.test(log), log.slice(-600));
      check(q("open-folder") !== null, "المحرر لم يبقَ");
      return "السجل فيه panic الخيط وخطأ الواجهة";
    }],
    ...RECOVERY1,
    ...extra,
  ]);
  await report("NOTE المرحلة 1: إنهاء العملية فجأة الآن (abort)");
  await sleep(500);
  await invoke("debug_crash", { kind: "abort" });
}

export async function crashPhase2(extra: Step[] = []) {
  await run([
    ["بعد الإغلاق غير المتوقع (المرحلة 2): نافذة بالعربية، وفتح مجلد السجل، ونسخ مساره", async () => {
      const modal = await waitFor("نافذة الإغلاق غير المتوقع", () => q("crashed-modal"), 20000);
      check(modal.textContent!.includes("The editor closed unexpectedly"), modal.textContent!);
      const dir = q("crashed-log-dir")!.textContent!;
      check(dir === `${DATA}/logs`, `مجلد السجل: ${dir}`);
      await shot("c1-crashed-dialog");
      q("crashed-open-log")!.click();
      await sleep(600);
      check((await openLog()).trim().endsWith(`path ${dir}`), `ما طُلب فتحه: ${await openLog()}`);
      q("crashed-copy-path")!.click();
      await sleep(400);
      check((await readText()) === dir, "المسار المنسوخ");
      const log = await tail();
      check(log.includes("ended unexpectedly") && log.includes("deliberate crash in a thread"), log.slice(-600));
      // لا محتوى ملفات المستخدم في السجل
      check(!log.includes("print("), "deref file in record2");
      q("crashed-close")!.click();
      await waitFor("إغلاق النافذة", () => !q("crashed-modal"), 3000);
      // والإغلاق السليم الآن يُنهي العلامة: بدء ثالث لن يعرض النافذة (يتحقق منه اختبار Rust)
      return dir;
    }],
    ...RECOVERY2,
    ...extra,
  ]);
  await report("DONE-NOMEEM");
}
