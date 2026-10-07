// اختبار تشغيل آلي للمحرر: يقود الواجهة الحقيقية (نقر الأزرار والكتابة) داخل التطبيق نفسه
// ويسجل النتائج عبر الأمر e2e_report. لا يُحمَّل إلا في وضع التطوير مع VITE_E2E=1:
//
//   MCE_E2E_LOG=سجل.log MCE_CONFIG_DIR=مجلد_مؤقت VITE_E2E=1 VITE_E2E_PROJECT=مشروع_منسوخ npm run tauri dev
//
// المشروع يجب أن يكون نسخة مؤقتة (الاختبار يكتب ملفات فيه). الأسطر "WAIT ..." في السجل
// تنتظر تعديلاً خارجياً على الملف المذكور يجريه سكربت الاختبار من خارج التطبيق.
import { invoke } from "@tauri-apps/api/core";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";

interface Hooks {
  openProject: (dir: string) => Promise<void>;
  view: () => EditorView | null;
}

const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report = (line: string) => invoke("e2e_report", { line });
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function waitFor<T>(what: string, probe: () => T | null | undefined | false, timeoutMs = 15000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = probe();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`انتهت مهلة انتظار: ${what}`);
    await sleep(40);
  }
}

async function click(id: string) {
  const el = await waitFor(`العنصر ${id}`, () => {
    const e = q(id) as HTMLButtonElement | null;
    return e && !e.disabled ? e : null;
  });
  el.click();
  await sleep(60);
}

/** يكتب في حقل React (input/textarea) كما لو كتب المستخدم. */
async function typeInto(id: string, text: string) {
  const el = (await waitFor(`الحقل ${id}`, () => q(id))) as HTMLInputElement | HTMLTextAreaElement;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(60);
}

async function pressEnter(id: string) {
  q(id)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await sleep(60);
}

/** يستبدل نص المحرر بمعاملة مستخدم عادية (تدخل سجل التراجع وتُطلق onChange). */
async function setEditorText(text: string) {
  const view = await waitFor("المحرر", () => hooks().view());
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  await sleep(80);
}

const editorText = () => hooks().view()?.state.doc.toString() ?? "";
const terminal = () => q("terminal-body")?.textContent ?? "";
const statusKind = () => q("run-status")?.getAttribute("data-kind") ?? "";
const headerText = () => q("header-file")?.textContent ?? "";

async function openFile(name: string) {
  await click(`file-${name}`);
  await waitFor(`فتح ${name}`, () => headerText().includes(name) && hooks().view());
  await sleep(120);
}

async function newFile(name: string) {
  await click("new-file");
  await typeInto("new-file-name", name);
  await click("new-create");
  await waitFor(`إنشاء ${name}`, () => headerText().includes(name));
}

async function runAndWaitStart() {
  await click("run");
  await waitFor("بدء التشغيل", () => statusKind() === "running");
}

const waitExit = (timeoutMs = 30000) =>
  waitFor("انتهاء التشغيل", () => statusKind() !== "running" && statusKind() !== "idle" && statusKind(), timeoutMs);

/** أقصى تأخر لحلقة أحداث الواجهة خلال مدة معينة (ms): صغير = الواجهة تتفاعل. */
async function maxUiLag(durationMs: number): Promise<number> {
  let worst = 0;
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const t = Date.now();
    await sleep(50);
    worst = Math.max(worst, Date.now() - t - 50);
  }
  return worst;
}

/** ينتظر أن يتغير الملف على القرص من خارج التطبيق (يجريه سكربت الاختبار عند رؤية WAIT). */
async function waitExternalEdit(name: string, marker: string) {
  await report(`WAIT ${name} ${marker}`);
  const start = Date.now();
  for (;;) {
    const f = await invoke<{ content: string }>("read_file", { name });
    if (f.content.includes(marker)) return;
    if (Date.now() - start > 20000) throw new Error(`لم يصل التعديل الخارجي على ${name}`);
    await sleep(100);
  }
}

const diskContent = async (name: string) => (await invoke<{ content: string }>("read_file", { name })).content;

function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

type Test = [name: string, body: () => Promise<string | void>];

const tests: Test[] = [
  ["قائمة الملفات: .م فقط، مرتبة، و.in كإدخال", async () => {
    const names = [...document.querySelectorAll('[data-testid^="file-"]')]
      .map((e) => e.getAttribute("data-testid")!.slice(5))
      .filter((n) => n !== "list");
    check(names.length >= 6, `عدد الملفات ${names.length}`);
    check(names.every((n) => n.endsWith(".م")), `ملف بامتداد آخر: ${names}`);
    check(names.join() === [...names].sort().join(), "غير مرتبة");
    check(q("file-اختبار_الخطوة2.م")!.textContent!.includes("⌨"), "لا شارة لملف الإدخال");
    return names.join(" | ");
  }],

  ["شريط الحالة: المفسّر وإصدار llvmlite", async () => {
    const text = await waitFor("معلومات البيئة", () => {
      const t = q("env-info")?.textContent ?? "";
      return t.includes("llvmlite") ? t : null;
    });
    check(text.includes(".env"), `المفسّر ليس من .env: ${text}`);
    return text;
  }],

  ["اسم الملف الجديد: رفض المسارات و.. و- وغير .م، وسؤال عند اسم موجود", async () => {
    await click("new-file");
    for (const bad of ["../x.م", "مجلد/س.م", "-س.م", "بلا_امتداد", ".م", "..م"]) {
      await typeInto("new-file-name", bad);
      check(q("new-file-error"), `قُبل الاسم ${bad}`);
      check((q("new-create") as HTMLButtonElement).disabled, `زر الإنشاء مفعّل مع ${bad}`);
    }
    await typeInto("new-file-name", "تحذير.م");
    check(q("new-file-exists") && q("new-replace") && q("new-open-existing"), "لم يُسأل عن الاسم الموجود");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await waitFor("إغلاق النافذة", () => !q("new-file-modal"));
    for (const bad of ["../x.م", "-س.م", "س.txt"]) {
      const refused = await invoke("save_file", { name: bad, content: "x", expectedStamp: null, force: true })
        .then(() => false, () => true);
      check(refused, `الخلفية قبلت الاسم ${bad}`);
    }
  }],

  ["حلقة لا نهائية صامتة: الواجهة تتفاعل والإيقاف يعمل", async () => {
    await newFile("حلقة.م");
    check(headerText().includes("غير محفوظ"), "الملف الجديد لا يظهر كغير محفوظ");
    await setEditorText("ع = 0\nطالما صواب:\n    ع += 1\n");
    await runAndWaitStart();
    check(!headerText().includes("غير محفوظ"), "لم يُحفظ قبل التشغيل");
    await report("CHECKPOINT loop-running");
    const lagPromise = maxUiLag(1500);
    await click("preset-toggle");                       // تفاعل مع الواجهة أثناء التشغيل
    check(q("preset-text"), "لوحة الإدخال الجاهز لم تفتح أثناء التشغيل");
    await click("preset-toggle");
    const lag = await lagPromise;
    check(lag < 250, `تأخر الواجهة ${lag}ms`);
    check(statusKind() === "running", "توقف البرنامج وحده");
    await click("stop");
    const kind = await waitExit(5000);
    check(kind === "stopped", `الحالة ${kind}`);
    await report("CHECKPOINT loop-stopped");
    return `أقصى تأخر للواجهة ${lag}ms`;
  }],

  ["حلقة لا نهائية تطبع بغزارة: الواجهة تتفاعل والإيقاف يعمل", async () => {
    await setEditorText('ع = 0\nطالما صواب:\n    ع += 1\n    اطبع("سطر رقم ", ع)\n');
    await runAndWaitStart();
    await waitFor("وصول مخرجات", () => terminal().includes("سطر رقم 100"));
    const lag = await maxUiLag(2000);
    check(lag < 600, `تأخر الواجهة ${lag}ms`);
    await click("stop");
    check((await waitExit(5000)) === "stopped", "لم يتوقف");
    await report("CHECKPOINT flood-stopped");
    return `أقصى تأخر للواجهة ${lag}ms، طول المخرجات المحتفظ بها ${terminal().length} حرف`;
  }],

  ["المهلة من الإعدادات", async () => {
    await click("settings");
    await typeInto("settings-timeout", "2");
    await click("settings-save");
    await setEditorText("طالما صواب:\n    ع = 1\n");
    const t0 = Date.now();
    await runAndWaitStart();
    const kind = await waitExit(8000);
    const took = Date.now() - t0;
    await click("settings");
    await typeInto("settings-timeout", "0");
    await click("settings-save");
    check(kind === "timeout", `الحالة ${kind}`);
    check(took > 1800 && took < 5000, `المدة ${took}ms`);
    return `انتهت بعد ${took}ms`;
  }],

  ["اقرأ التفاعلية: الرسالة تظهر قبل الإدخال، والإدخال اليدوي وإنهاء الإدخال يعملان", async () => {
    await openFile("تفاعلي.م");
    await runAndWaitStart();
    await waitFor("ظهور رسالة اقرأ قبل أي إدخال", () => terminal().includes("بداية") && terminal().includes("ما اسمك؟ "));
    check(!terminal().includes("اهلا"), "تابع البرنامج دون إدخال");
    await typeInto("stdin-input", "سارة");
    await pressEnter("stdin-input");
    await waitFor("الرد على الاسم", () => terminal().includes("اهلا سارة") && terminal().includes("عمرك؟ "));
    await typeInto("stdin-input", "30");
    await click("stdin-send");
    await waitFor("الرد على العمر", () => terminal().includes("31"));
    check(statusKind() === "running", "انتهى قبل نهاية الإدخال");
    await click("stdin-close");
    const kind = await waitExit();
    check(kind === "ok", `الحالة ${kind}`);
    check(terminal().includes("[]"), "اقرأ() بعد نهاية الإدخال لم ترجع نصاً فارغاً");
    check(document.querySelector(".seg-stdin")?.textContent?.includes("سارة"), "الإدخال لا يُعرض في المخرجات");
  }],

  ["الإدخال الجاهز: اختبار_الخطوة2.م مع ملف .in يعطي 80 نجح / 0 فشل", async () => {
    await openFile("اختبار_الخطوة2.م");
    await click("preset-toggle");
    const preset = (q("preset-text") as HTMLTextAreaElement).value;
    check(preset.includes("42") && preset.includes("3.5"), `لم يُحمَّل ملف .in: ${JSON.stringify(preset)}`);
    await click("preset-toggle");
    await runAndWaitStart();
    // stdin يبقى مفتوحاً بعد الإدخال الجاهز، وآخر اقرأ() في الاختبار تنتظر نهاية الإدخال
    await waitFor("بلوغ آخر اقرأ", () => terminal().includes("عدد(اقرأ())"));
    await sleep(300);
    check(statusKind() === "running", "لم ينتظر البرنامج نهاية الإدخال");
    await click("stdin-close");
    const kind = await waitExit();
    const summary = /نجح: \d+ +\| +فشل: \d+[^\n]*/.exec(terminal())?.[0] ?? "(لا ملخص)";
    check(/نجح: 80 +\| +فشل: 0/.test(terminal()), summary);
    check(kind === "ok", `الحالة ${kind}`);
    return summary;
  }],

  ["تعديل خارجي ثم «تشغيل»: تحذير بلا كتابة، ثم إلغاء / إعادة تحميل / استبدال", async () => {
    await openFile("خارجي.م");
    await setEditorText('اطبع("من المحرر")\n');
    await waitExternalEdit("خارجي.م", "تعديل خارجي 1");
    await click("run");
    await waitFor("نافذة التعارض", () => q("conflict-modal"));
    check(statusKind() !== "running", "بدأ التشغيل رغم التعارض");
    check((await diskContent("خارجي.م")).includes("تعديل خارجي 1"), "كُتب فوق التعديل الخارجي");
    await click("conflict-cancel");
    check((await diskContent("خارجي.م")).includes("تعديل خارجي 1"), "الإلغاء كتب على القرص");
    check(editorText().includes("من المحرر"), "الإلغاء غيّر المحرر");

    await click("run");
    await click("conflict-reload");
    await waitFor("إعادة التحميل", () => editorText().includes("تعديل خارجي 1"));
    check(!headerText().includes("غير محفوظ"), "بقي غير محفوظ بعد إعادة التحميل");

    await setEditorText('اطبع("من المحرر 2")\n');
    await waitExternalEdit("خارجي.م", "تعديل خارجي 2");
    await click("run");
    await click("conflict-overwrite");
    check((await waitExit()) === "ok", "لم ينجح التشغيل بعد الاستبدال");
    check(terminal().includes("من المحرر 2"), "لم يُشغَّل محتوى المحرر");
    check((await diskContent("خارجي.م")).includes("من المحرر 2"), "لم يُكتب محتوى المحرر بعد الموافقة");

    // تعديل خارجي والملف بلا تعديلات في المحرر: لا تشغيل لنسخة غير المعروضة دون سؤال
    await waitExternalEdit("خارجي.م", "تعديل خارجي 3");
    await click("run");
    await waitFor("نافذة التعارض", () => q("conflict-modal"));
    await click("conflict-reload");
    await waitFor("إعادة التحميل", () => editorText().includes("تعديل خارجي 3"));
  }],

  ["برنامج فيه تحذير ينجح: التحذيرات تظهر", async () => {
    await openFile("تحذير.م");
    await click("run");
    const kind = await waitExit();
    check(kind === "warnings", `الحالة ${kind}`);
    const err = [...document.querySelectorAll(".seg-stderr")].map((e) => e.textContent).join("");
    check(err.includes("[تحذير دلالي]"), "التحذير غير معروض كـ stderr");
    check([...document.querySelectorAll(".seg-stdout")].some((e) => e.textContent!.includes("5")), "مخرجات البرنامج مفقودة");
    check(q("run-status")!.textContent!.includes("رمز الخروج 0"), "رمز الخروج غير معروض");
  }],

  ["برنامج ينهار بعد أن طبع أسطراً: الأسطر والخطأ معاً", async () => {
    await openFile("انهيار.م");
    await click("run");
    const kind = await waitExit();
    check(kind === "runtime", `الحالة ${kind}`);
    const text = terminal();
    for (const line of ["سطر 1", "سطر 2", "سطر 3", "[خطأ تشغيل]", "القسمة على صفر"]) {
      check(text.includes(line), `مفقود: ${line}`);
    }
    check(text.indexOf("سطر 3") < text.indexOf("[خطأ تشغيل]"), "الترتيب الزمني مقلوب");
    check(!text.includes("لا يظهر"), "استمر بعد الخطأ");
    check(q("run-status")!.textContent!.includes("رمز الخروج 3"), q("run-status")!.textContent!);
  }],

  ["خطأ في الكود قبل التنفيذ", async () => {
    await openFile("خطأ_كود.م");
    await click("run");
    const kind = await waitExit();
    check(kind === "compile", `الحالة ${kind}`);
    check(terminal().includes("[خطأ دلالي]") && terminal().includes("تلميح"), "رسالة الخطأ ناقصة");
    check(q("run-status")!.textContent!.includes("رمز الخروج 2"), q("run-status")!.textContent!);
  }],

  ["الحفظ: علامة «غير محفوظ» و Ctrl+S", async () => {
    await openFile("ا.م");
    const original = editorText();
    await setEditorText(original + "# تعليق جديد\n");
    check(headerText().includes("غير محفوظ"), "لا علامة في العنوان");
    check(q("file-ا.م")!.textContent!.includes("●"), "لا علامة في القائمة");
    check(!(await diskContent("ا.م")).includes("تعليق جديد"), "كُتب قبل الحفظ");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("زوال العلامة", () => !headerText().includes("غير محفوظ"));
    check((await diskContent("ا.م")).includes("تعليق جديد"), "لم يُكتب على القرص");
  }],

  ["سجل تراجع مستقل لكل ملف", async () => {
    await openFile("ا.م");
    const a0 = editorText();
    await setEditorText(a0 + "# تعديل في ا\n");
    await openFile("ب.م");
    const b0 = editorText();
    check(b0.includes("ملف ب") && !b0.includes("ملف ا"), "محتوى ب خاطئ");
    await setEditorText(b0 + "# تعديل في ب\n");
    await openFile("ا.م");
    check(editorText() === a0 + "# تعديل في ا\n", "لم يُحفظ تعديل ا عند التبديل");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === a0, `التراجع في ا أعطى: ${JSON.stringify(editorText())}`);
    check(!undo(hooks().view()!) || editorText() === a0, "تراجع إضافي غيّر ا");
    await sleep(100);
    check(!editorText().includes("ملف ب"), "نص ب ظهر داخل ا بعد التراجع");
    await openFile("ب.م");
    check(editorText() === b0 + "# تعديل في ب\n", "ضاع تعديل ب");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === b0, "التراجع في ب لم يُرجع نصه الأصلي");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === b0 && !editorText().includes("ملف ا"), "نص ا ظهر داخل ب");
  }],
];

export async function runScenario() {
  const project = import.meta.env.VITE_E2E_PROJECT as string;
  await waitFor("جاهزية الواجهة", () => (window as unknown as { __mce?: Hooks }).__mce && q("open-folder"));
  await report(`START ${new Date().toISOString()}`);
  await hooks().openProject(project);
  await waitFor("تحميل المشروع", () => q("file-ا.م"));

  let failed = 0;
  for (const [name, body] of tests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      failed += 1;
      await report(`FAIL ${name} — ${(err as Error).message}`);
      // نعيد الواجهة إلى حالة نظيفة قدر الإمكان قبل الاختبار التالي
      await invoke("run_stop").catch(() => {});
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await sleep(500);
    }
  }
  // يُترك ملف ب معدّلاً دون حفظ: سكربت الاختبار يتحقق بعدها من تحذير إغلاق النافذة
  await setEditorText(editorText() + "# غير محفوظ عمداً\n");
  await report(`DONE failed=${failed} total=${tests.length}`);

  // إغلاق النافذة (يرسله سكربت الاختبار كما يفعل زر ✕) وفيها تعديلات غير محفوظة
  try {
    await report("WAIT-CLOSE 1");
    await waitFor("تحذير الإغلاق", () => q("close-modal"), 20000);
    check(q("close-modal")!.textContent!.includes("ب.م"), "الملف غير المحفوظ غير مذكور");
    await click("close-cancel");
    await sleep(300);
    await report("PASS إغلاق النافذة مع تعديلات غير محفوظة: تحذير، و«إلغاء» يبقي المحرر مفتوحاً");

    await openFile("حلقة.م");
    await setEditorText("طالما صواب:\n    ع = 1\n");
    await runAndWaitStart();
    await report("WAIT-CLOSE 2");
    await waitFor("تحذير الإغلاق", () => q("close-modal"), 20000);
    await report("CHECKPOINT closing-with-running-program");
    await click("close-discard");
  } catch (err) {
    await report(`FAIL إغلاق النافذة — ${(err as Error).message}`);
  }
}
