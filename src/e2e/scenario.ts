// اختبار تشغيل آلي للمحرر: يقود الواجهة الحقيقية (نقر الأزرار والكتابة) داخل التطبيق نفسه
// ويسجل النتائج عبر الأمر e2e_report. لا يُحمَّل إلا في وضع التطوير مع VITE_E2E=1:
//
//   MCE_E2E_LOG=سجل.log MCE_CONFIG_DIR=مجلد_مؤقت VITE_E2E=1 VITE_E2E_PROJECT=مشروع_منسوخ npm run tauri dev
//
// المشروع يجب أن يكون نسخة مؤقتة (الاختبار يكتب ملفات فيه). الأسطر "WAIT ..." في السجل
// تنتظر تعديلاً خارجياً على الملف المذكور يجريه سكربت الاختبار من خارج التطبيق.
import { invoke } from "@tauri-apps/api/core";
import { undo } from "@codemirror/commands";
import { acceptCompletion, completionStatus, currentCompletions, setSelectedCompletion, startCompletion } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { forEachDiagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import type { LanguageTables } from "../language/info";
import { CompilerDiagnostic, parseTextDiagnostics } from "../language/diagnostics";
import { Problem, buildProblems } from "../language/problems";
import { terminalTests } from "./terminal";

interface Hooks {
  openProject: (dir: string) => Promise<void>;
  view: () => EditorView | null;
  tables: () => LanguageTables;
  problems: () => { name: string; items: Problem[] } | null;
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

/** يعلن نقطة فحص ويمهل سكربت الاختبار الخارجي ليفحص العمليات قبل المتابعة. */
async function checkpoint(name: string) {
  await report(`CHECKPOINT ${name}`);
  await sleep(1500);
}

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

// ---------------------------------------------------------------- أدوات اختبار دعم اللغة

/** (نص الرمز، فئته) لكل رموز الملف المعروض، من شجرة الصيغة التي يبني عليها المحرر التلوين. */
function tokens(): Array<[string, string]> {
  const view = hooks().view()!;
  const tree = ensureSyntaxTree(view.state, view.state.doc.length, 5000);
  if (!tree) throw new Error("لم يكتمل تحليل الملف");
  const out: Array<[string, string]> = [];
  tree.iterate({
    enter(node) {
      if (node.node.firstChild === null && node.name !== "Document") {
        out.push([view.state.sliceDoc(node.from, node.to), node.name]);
      }
    },
  });
  return out;
}

/** لون الحرف المرسوم فعلاً عند موضع في المحرر (للتأكد أن الفئة تُلوَّن لا أنها مصنّفة فقط). */
async function colorAt(pos: number): Promise<string> {
  const view = hooks().view()!;
  view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  await sleep(120);
  const start = view.coordsAtPos(pos, 1)!;
  const end = view.coordsAtPos(pos + 1, -1)!;
  const el = document.elementFromPoint((start.left + end.left) / 2, (start.top + start.bottom) / 2);
  if (!el) throw new Error(`لا عنصر مرسوم عند الموضع ${pos}`);
  return getComputedStyle(el).color;
}

/** يطلب التقاط صورة للنافذة من سكربت الاختبار الخارجي. */
async function shot(name: string) {
  await report(`SHOT ${name}`);
  await sleep(1300);
}

async function pressKey(key: string, keyCode: number, shiftKey = false) {
  hooks().view()!.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", { key, keyCode, which: keyCode, shiftKey, bubbles: true, cancelable: true }),
  );
  await sleep(50);
}

/** يكتب نصاً حرفاً حرفاً عند المؤشر كإدخال مستخدم. */
async function typeText(text: string) {
  const view = hooks().view()!;
  for (const ch of text) {
    const head = view.state.selection.main.head;
    view.dispatch({ changes: { from: head, insert: ch }, selection: { anchor: head + ch.length }, userEvent: "input.type" });
    await sleep(15);
  }
  await sleep(60);
}

function cursorToEnd() {
  const view = hooks().view()!;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.focus();
}

const cursorLineCol = () => {
  const view = hooks().view()!;
  const head = view.state.selection.main.head;
  const line = view.state.doc.lineAt(head);
  return [line.number, head - line.from + 1];
};

async function completionLabels(): Promise<string[]> {
  const view = hooks().view()!;
  startCompletion(view);
  await waitFor("ظهور الإكمال", () => completionStatus(view.state) === "active", 4000);
  return currentCompletions(view.state).map((c) => c.label);
}

function editorDiagnostics() {
  const view = hooks().view()!;
  const out: Array<{ from: number; to: number; severity: string; message: string; text: string }> = [];
  forEachDiagnostic(view.state, (d, from, to) => {
    out.push({ from, to, severity: d.severity, message: d.message, text: view.state.sliceDoc(from, to) });
  });
  return out;
}

const problemsCount = () => {
  const chip = q("problems");
  return chip ? [Number(chip.getAttribute("data-errors")), Number(chip.getAttribute("data-warnings"))] : null;
};

async function waitProblems(errors: number, warnings: number, timeoutMs = 6000) {
  await waitFor(`نتيجة الفحص ${errors}/${warnings}`, () => {
    const c = problemsCount();
    return c && c[0] === errors && c[1] === warnings;
  }, timeoutMs);
}

const languageTests: Test[] = [
  ["وصف اللغة يُجلب من المجمّع عند الإقلاع", async () => {
    const info = (await waitFor("جداول اللغة", () => (hooks().tables().info.version > 0 ? hooks().tables() : null))).info;
    check(info.features.includes("check") && info.features.includes("list-keywords"), `الميزات: ${info.features}`);
    check(info.keywords.length >= 16 && info.builtins.length >= 17 && info.types.length >= 10, "الوصف ناقص");
    return `${info.keywords.length} كلمة مفتاحية، ${info.compound_keywords.length} مركبة، ${info.types.length} نوع، ` +
      `${info.constants.length} ثابت، ${info.builtins.length} مدمجة، ${info.operators.length} معامل`;
  }],

  ["التلوين: كل كلمات اللغة وصيغها في كل_اللغة.م تُصنَّف وتُلوَّن", async () => {
    await openFile("كل_اللغة.م");
    const { info } = hooks().tables();
    const all = tokens();
    const kindsOf = new Map<string, Set<string>>();
    for (const [text, kind] of all) {
      const key = text.replace(/\s+/g, " ");
      if (!kindsOf.has(key)) kindsOf.set(key, new Set());
      kindsOf.get(key)!.add(kind);
    }
    const missing: string[] = [];
    const expect = (text: string, shortKind: string) => {
      const kind = "lang" + shortKind[0].toUpperCase() + shortKind.slice(1);
      if (!kindsOf.get(text)?.has(kind)) missing.push(`${text}→${kind} (وُجد: ${[...(kindsOf.get(text) ?? [])].join("/") || "لا شيء"})`);
    };
    for (const kw of info.keywords) {
      for (const w of [kw.word, ...kw.aliases]) expect(w, kw.kind === "logic" ? "logicOperator" : "keyword");
    }
    expect("غير ذلك", "keyword");
    const constantWords = new Set(info.constants.map((c) => c.word));
    for (const t of info.types) if (!constantWords.has(t.word)) expect(t.word, "type");   // لاشيء: ثابت ونوع
    for (const c of info.constants) expect(c.word, "constant");
    for (const b of info.builtins) for (const n of [b.name, ...b.aliases]) expect(n, "builtin");
    for (const op of info.operators) if (!/^[\u0600-\u06FF]+$/.test(op.symbol)) expect(op.symbol, "operator");
    for (const p of info.punctuation) expect(p, "punctuation");
    // صيغ بعينها
    expect("1.75", "number"); expect("3.14", "number"); expect("0.5", "number"); expect("25", "number");
    expect("٤٢", "number"); expect("۷", "number");
    expect("'م'", "character"); expect("'\\n'", "character"); expect("'\\''", "character");
    // رموز الهروب المتجاورة تُدمج في عقدة واحدة، فنبحث عن كل واحد داخل عقد الهروب
    const escapes = all.filter(([, k]) => k === "langEscape").map(([t]) => t).join(" ");
    for (const esc of ["\\n", "\\t", '\\"', "\\\\"]) if (!escapes.includes(esc)) missing.push(`${esc}→escape`);
    expect("جمع", "definition"); expect("نقطة", "definition"); expect("جمع", "call"); expect("نقطة", "call");
    expect("عداد", "variable");
    // حقول الهيكل (في تعريفه وبعد النقطة) فئة مستقلة، ونوع الحقل نوع
    expect("س", "field"); expect("ص", "field");
    check(missing.length === 0, `غير مصنّف كما يجب: ${missing.join(" ؛ ")}`);

    // كلمات ليست من اللغة أو خارج صيغتها لا تُلوَّن كمفتاحية
    check([...kindsOf.get("خطأ")!].join() === "langVariable", `خطأ لُوّنت ككلمة من اللغة: ${[...kindsOf.get("خطأ")!]}`);
    check(kindsOf.get("عام")?.has("langVariable") && kindsOf.get("عام")?.has("langKeyword"), "عام: يجب أن تكون مفتاحية في التصريح ومتغيراً خارجه");
    check(kindsOf.get("عدد")?.has("langBuiltin") && kindsOf.get("عدد")?.has("langType"), "عدد: نوع في التصريح ودالة عند الاستدعاء");
    const invalid = all.filter(([, k]) => k === "langInvalid").map(([t]) => t);
    check(invalid.length === 0, `رموز عُدّت غير صالحة: ${invalid.join(" ")}`);
    check(all.some(([t, k]) => k === "langComment" && t.startsWith("# ----")), "التعليقات غير مصنّفة");
    check(all.some(([t, k]) => k === "langString" && t.includes("العمر")), "النصوص غير مصنّفة");
    const unknownKinds = [...new Set(all.map(([, k]) => k))].filter((k) => !k.startsWith("lang"));
    check(unknownKinds.length === 0, `فئات خارج جدول المحرر: ${unknownKinds}`);
    // لا رمز غير مصنّف من النص غير الفراغ
    const view = hooks().view()!;
    const covered = all.reduce((n, [t]) => n + t.length, 0);
    const nonSpace = view.state.doc.toString().replace(/\s/g, "").length;
    const coveredNonSpace = all.reduce((n, [t]) => n + t.replace(/\s/g, "").length, 0);
    check(coveredNonSpace === nonSpace, `أحرف بلا تصنيف: ${nonSpace - coveredNonSpace} من ${nonSpace}`);
    void covered;

    // الألوان المرسومة فعلاً: فئات مختلفة ← ألوان مختلفة
    const doc = view.state.doc.toString();
    const at = (needle: string) => {
      const i = doc.indexOf(needle);
      if (i < 0) throw new Error(`لا يوجد ${needle}`);
      return i;
    };
    const probes: Record<string, number> = {
      comment: at("# ملف"), variable: at("اسم نص"), type: at("نص = "), string: at('"علي"') + 1,
      character: at("'م'"), number: at("25"), constant: at("صواب"), keyword: at("ثابت ط"),
      operator: at("= \"علي\""), escape: at("\\n"), builtin: at("نسخ("), punctuation: at("[1, 2"),
      logicOperator: at("و عمر"), definition: at("جمع(ا عدد"), call: at("جمع(ن.س"), field: at("ن.س") + 2,
    };
    const colors: Record<string, string> = {};
    for (const [kind, pos] of Object.entries(probes)) colors[kind] = await colorAt(pos);
    const distinct = new Set(Object.values(colors));
    check(distinct.size === Object.keys(colors).length, `ألوان متطابقة بين فئات: ${JSON.stringify(colors)}`);

    // لقطات للتحقق البصري، مقطعاً مقطعاً
    const total = view.state.doc.lines;
    const perShot = 15;
    for (let first = 1, n = 1; first <= total; first += perShot, n++) {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(first).from, { y: "start" }) });
      await sleep(250);
      await shot(`lang-${n}`);
    }
    return `${all.length} رمزاً، ${kindsOf.size} نصاً مختلفاً، كلها مصنّفة`;
  }],

  ["الإزاحة: تلقائية بعد ':'، وعكسية عند «غير ذلك»، و Tab = 4 مسافات", async () => {
    await newFile("ازاحة.م");
    cursorToEnd();
    await typeText("داله ف(س عدد) عدد:");
    await pressKey("Enter", 13);
    await typeText("اذا س > 1:   # تعليق بعد النقطتين");
    await pressKey("Enter", 13);
    await typeText("ارجع 1");
    await pressKey("Enter", 13);
    check(editorText() === "داله ف(س عدد) عدد:\n    اذا س > 1:   # تعليق بعد النقطتين\n        ارجع 1\n        ", JSON.stringify(editorText()));
    await typeText("غير ذلك");
    check(editorText().endsWith("\n    غير ذلك"), `لم تُزَح عكسياً: ${JSON.stringify(editorText().split("\n").pop())}`);
    await typeText(":");
    await pressKey("Enter", 13);
    check(editorText().endsWith("    غير ذلك:\n        "), "لا إزاحة بعد «غير ذلك:»");
    await typeText('ارجع "نص فيه : نقطتان"');
    await pressKey("Enter", 13);
    check(editorText().endsWith("\"\n        "), "أُزيح بسبب ':' داخل نص");
    // Tab: إلى مضاعف 4 التالي، و Shift+Tab يعيد مستوى
    await typeText("س");
    await pressKey("Tab", 9);
    check(editorText().endsWith("        س   "), `Tab: ${JSON.stringify(editorText().split("\n").pop())}`);
    await pressKey("Tab", 9);
    check(editorText().endsWith("        س       "), "Tab ثانية لم تضف 4");
    await pressKey("Tab", 9, true);
    check(editorText().endsWith("    س       "), `Shift+Tab: ${JSON.stringify(editorText().split("\n").pop())}`);
    // «غير ذلك» في المستوى الأعلى
    await setEditorText("اذا صواب:\n    اطبع(1)\n    ");
    cursorToEnd();
    await typeText("غير ذلك");
    check(editorText() === "اذا صواب:\n    اطبع(1)\nغير ذلك", JSON.stringify(editorText()));
  }],

  ["الإكمال التلقائي: كلمات اللغة + أسماء الملف، وتلميح صيغة الدالة المدمجة", async () => {
    await setEditorText("داله مساحة_المربع(ضلع عدد) عدد:\n    ارجع ضلع * ضلع\nهيكل مستطيل:\n    عرض\nمسافة_كلية = 5\n");
    cursorToEnd();
    await typeText("مس");
    let labels = await completionLabels();
    check(labels.includes("مساحة_المربع") && labels.includes("مسافة_كلية") && labels.includes("مستطيل"), `أسماء الملف: ${labels.slice(0, 12)}`);
    await setEditorText("س = 1\n");
    cursorToEnd();
    await typeText("ا");
    labels = await completionLabels();
    for (const w of ["اطبع", "اذا", "اقرأ", "استبدال", "ارجع", "او"]) check(labels.includes(w), `ناقص في الإكمال: ${w} (${labels})`);
    check(!labels.includes("خطأ"), "اقتُرحت كلمة ليست من اللغة");
    const view = hooks().view()!;
    const print = currentCompletions(view.state).find((c) => c.label === "اطبع")!;
    check(String(print.info).includes("اطبع(") , "لا صيغة في معلومات الإكمال");
    // داخل نص: لا إكمال
    await setEditorText('س = "ا');
    cursorToEnd();
    startCompletion(view);
    await sleep(500);
    check(completionStatus(view.state) !== "active", "ظهر الإكمال داخل نص");
    // تلميح الصيغة داخل قوسي دالة مدمجة
    await setEditorText("س = قص(");
    cursorToEnd();
    const tip = await waitFor("تلميح الصيغة", () => document.querySelector(".lang-tooltip")?.textContent, 3000);
    check(tip.includes("قص(النص, البداية, النهاية)"), `التلميح: ${tip}`);
    await shot("signature");
    await setEditorText("س = جمع(");
    cursorToEnd();
    await sleep(300);
    check(!document.querySelector(".lang-tooltip"), "تلميح لدالة غير مدمجة");
    await setEditorText("# ملف الإزاحة\n");
  }],

  ["تلميح عند المرور بالمؤشر فوق دالة مدمجة", async () => {
    await setEditorText('اطبع(طول("نص"))\n');
    const view = hooks().view()!;
    const pos = view.state.doc.toString().indexOf("طول") + 1;
    const coords = view.coordsAtPos(pos)!;
    const init = { clientX: (coords.left + coords.right) / 2, clientY: (coords.top + coords.bottom) / 2, bubbles: true };
    view.contentDOM.dispatchEvent(new MouseEvent("mousemove", init));
    const tip = await waitFor("تلميح المرور", () => document.querySelector(".cm-tooltip-hover .lang-tooltip")?.textContent, 3000);
    check(tip.includes("طول(المجموعة)") && tip.includes("عدد"), `التلميح: ${tip}`);
    view.contentDOM.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    await setEditorText("# ملف الإزاحة\n");
  }],

  ["الإكمال في موضع النوع وبعد النقطة، وقالب الهيكل", async () => {
    const program = "هيكل نقطة:\n    س عدد\n    ص عدد\nم مؤشر[نقطة] = جديد(نقطة(1, 2))\n";
    await setEditorText(program);
    cursorToEnd();
    await typeText("اطبع(م.");
    let labels = await completionLabels();
    check(labels.join() === "س,ص", `حقول ما يشير إليه المؤشر: ${labels}`);
    await setEditorText(program + "ق قائمة[");
    cursorToEnd();
    labels = await completionLabels();
    const { info } = hooks().tables();
    check(labels.includes("نقطة") && info.types.every((t) => labels.includes(t.word)), `أنواع داخل [ ]: ${labels}`);
    check(!labels.includes("اطبع") && !labels.includes("م"), `غير الأنواع في موضع النوع: ${labels}`);
    await setEditorText(program + "جديدة ");
    cursorToEnd();
    labels = await completionLabels();
    check(labels.includes("نقطة") && labels.includes("مؤشر") && !labels.includes("اطبع"), `بعد اسم المتغير: ${labels}`);
    // القالب: يُدرج بإزاحته، ومواضعه تُملأ بالكتابة
    await setEditorText("");
    cursorToEnd();
    await typeText("هي");
    await completionLabels();
    const view = hooks().view()!;
    const index = currentCompletions(view.state).findIndex((c) => c.detail === "قالب" && c.label === "هيكل");
    check(index >= 0, "لا قالب للهيكل في أول السطر");
    view.dispatch({ effects: setSelectedCompletion(index) });
    await sleep(250);          // القائمة تتجاهل القبول في لحظة ظهورها (حماية من ضغطة غير مقصودة)
    check(acceptCompletion(view), "لم يُقبل القالب");
    await sleep(150);
    check(editorText() === "هيكل الاسم:\n    حقل عدد", `القالب أدرج: ${JSON.stringify(editorText())}`);
    // الموضع الأول محدَّد: الكتابة تستبدله
    view.dispatch(view.state.replaceSelection("لاعب"));
    await sleep(80);
    check(editorText().startsWith("هيكل لاعب:"), `أول موضع في القالب: ${JSON.stringify(editorText())}`);
    await shot("snippet");
    await setEditorText("# ملف الإزاحة\n");
  }],

  ["الفحص أثناء الكتابة: علامات الأخطاء والتحذيرات مع التلميح، بلا حفظ ولا تنفيذ", async () => {
    await openFile("خطأ_كود.م");
    await waitProblems(1, 0);
    let diags = await waitFor("علامات المحرر", () => (editorDiagnostics().length ? editorDiagnostics() : null), 3000);
    check(diags.length === 1 && diags[0].severity === "error" && diags[0].text === "غير_معرف", JSON.stringify(diags));
    // العلامات تبقى بعد إعادة رسم الواجهة (فتح وإغلاق لوحة مثلاً)
    await click("preset-toggle");
    await click("preset-toggle");
    await sleep(200);
    check(editorDiagnostics().length === 1, "اختفت العلامات بعد إعادة رسم الواجهة");
    check(diags[0].message.includes("غير معرف") && diags[0].message.includes("تلميح:"), diags[0].message);
    check(document.querySelector(".cm-lintRange-error") && document.querySelector(".cm-lint-marker-error"), "لا علامة خطأ مرسومة");
    const before = await diskContent("خطأ_كود.م");

    const t0 = Date.now();
    await setEditorText('اطبع("لا يُنفَّذ")\nعداد = 5\nعداد + 1\nاطبع(عدد + 1)\n');
    await sleep(500);
    check(problemsCount()![0] === 1 && problemsCount()![1] === 0, "فُحص قبل مرور ثانية من التوقف عن الكتابة");
    await waitProblems(1, 1);
    const waited = Date.now() - t0;
    diags = await waitFor("علامات المحرر", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    const error = diags.find((d) => d.severity === "error")!;
    const warning = diags.find((d) => d.severity === "warning")!;
    check(error.text === "عدد" && error.message.includes("هل تقصد 'عداد'؟"), JSON.stringify(error));
    check(warning && document.querySelector(".cm-lintRange-warning"), "لا علامة تحذير");
    check((await diskContent("خطأ_كود.م")) === before, "الفحص كتب على القرص");
    check(!terminal().includes("لا يُنفَّذ"), "الفحص نفّذ البرنامج");

    await setEditorText("س = 5\nاطبع(س)\n");
    await waitProblems(0, 0);
    await sleep(200);
    check(editorDiagnostics().length === 0 && !document.querySelector(".cm-lintRange-error"), "بقيت علامات بعد التصحيح");
    // خطأ نحوي بعد نهاية السطر، وخطأ لفظي
    await setEditorText("اذا صواب\n    اطبع(1)\n");
    await waitProblems(1, 0);
    await waitFor("علامة الخطأ النحوي", () => editorDiagnostics()[0]?.message.includes("نحوي"));
    await setEditorText('س = "نص غير مغلق\n');
    await waitFor("علامة الخطأ اللفظي", () => editorDiagnostics()[0]?.message.includes("لفظي"));
    check(editorDiagnostics()[0].text.startsWith('"نص'), JSON.stringify(editorDiagnostics()[0]));
    await shot("diagnostics-source");
    await setEditorText(before);
    await waitProblems(1, 0);
    return `ظهرت النتيجة بعد ${waited}ms من آخر تعديل`;
  }],

  ["النقر على الخطأ في المخرجات ينقل المؤشر (خطأ كود، خطأ تشغيل، ومن ملف آخر)", async () => {
    await openFile("خطأ_كود.م");
    await setEditorText("س = 1\nص = 2\nاطبع(س + مجهول)\n");
    await click("run");
    check((await waitExit()) === "compile", "لم يُبلَّغ عن خطأ الكود");
    const link = await waitFor("رابط الموضع", () => document.querySelector<HTMLElement>('[data-testid="terminal-body"] .out-link'));
    check(link.textContent === "سطر 3:10", link.textContent ?? "");
    hooks().view()!.dispatch({ selection: { anchor: 0 } });
    link.click();
    await sleep(200);
    check(String(cursorLineCol()) === "3,10", `المؤشر عند ${cursorLineCol()}`);
    // التحليل النصي الاحتياطي لرسائل المجمّع
    const parsed = parseTextDiagnostics(terminal());
    check(parsed.length === 1 && parsed[0].line === 3 && parsed[0].column === 10 && parsed[0].length === 5 && parsed[0].hint,
      `التحليل النصي: ${JSON.stringify(parsed)}`);
    await shot("jump");

    // من ملف آخر: النقر يفتح ملف التشغيل ثم ينتقل
    await openFile("ا.م");
    document.querySelector<HTMLElement>('[data-testid="terminal-body"] .out-link')!.click();
    await waitFor("فتح ملف الخطأ", () => headerText().includes("خطأ_كود.م") && hooks().view());
    await waitFor("الانتقال", () => String(cursorLineCol()) === "3,10", 3000);

    // خطأ تشغيل
    await setEditorText("اطبع(غير_معرف)\n");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("حفظ", () => !headerText().includes("غير محفوظ"));
    await openFile("انهيار.م");
    await click("run");
    check((await waitExit()) === "runtime", "لم يقع خطأ التشغيل");
    const rt = await waitFor("رابط خطأ التشغيل", () => document.querySelector<HTMLElement>('[data-testid="terminal-body"] .out-link'));
    rt.click();
    await sleep(200);
    check(cursorLineCol()[0] === 5, `المؤشر عند ${cursorLineCol()}`);
  }],
];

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

  ...languageTests,

  ["اسم الملف الجديد: رفض المسارات و.. و- وغير .م، وسؤال عند اسم موجود", async () => {
    await click("new-file");
    for (const bad of ["../x.م", "/س.م", "مجلد//س.م", "مجلد/-س.م", "-س.م", "بلا_امتداد", ".م", "..م"]) {
      await typeInto("new-file-name", bad);
      check(q("new-file-error"), `قُبل الاسم ${bad}`);
      check((q("new-create") as HTMLButtonElement).disabled, `زر الإنشاء مفعّل مع ${bad}`);
    }
    // اسم بمجلد فرعي مقبول (الوحدات تُستورد من مجلدات)
    await typeInto("new-file-name", "مجلد/س.م");
    check(!q("new-file-error") && !(q("new-create") as HTMLButtonElement).disabled, "رُفض اسم بمجلد فرعي");
    await typeInto("new-file-name", "تحذير.م");
    check(q("new-file-exists") && q("new-replace") && q("new-open-existing"), "لم يُسأل عن الاسم الموجود");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await waitFor("إغلاق النافذة", () => !q("new-file-modal"));
    await openFile("ا.م");
    for (const bad of ["../x.م", "-س.م", "س.txt", "/tmp/س.م", "ا/../../ب.م"]) {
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
    await checkpoint("loop-running");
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
    await checkpoint("loop-stopped");
    return `أقصى تأخر للواجهة ${lag}ms`;
  }],

  ["حلقة لا نهائية تطبع بغزارة: الواجهة تتفاعل والإيقاف يعمل", async () => {
    await setEditorText('ع = 0\nطالما صواب:\n    ع += 1\n    اطبع("سطر رقم ", ع)\n');
    await runAndWaitStart();
    await waitFor("وصول مخرجات", () => terminal().includes("سطر رقم 100"));
    await checkpoint("flood-running");
    const lag = await maxUiLag(3000);
    check(lag < 400, `تأخر الواجهة ${lag}ms`);
    await click("stop");
    check((await waitExit(5000)) === "stopped", "لم يتوقف");
    await checkpoint("flood-stopped");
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

  ["الإدخال الجاهز: اختبار_الخطوة2.م مع ملف .in يصل البرنامج ويتم حتى ملخصه", async () => {
    await openFile("اختبار_الخطوة2.م");
    await click("preset-toggle");
    const preset = (q("preset-text") as HTMLTextAreaElement).value;
    check(preset.includes("42") && preset.includes("3.5"), `لم يُحمَّل ملف .in: ${JSON.stringify(preset)}`);
    await click("preset-toggle");
    await runAndWaitStart();
    // stdin يبقى مفتوحاً بعد الإدخال الجاهز، وآخر اقرأ() في الاختبار تنتظر نهاية الإدخال
    await waitFor("بلوغ آخر اقرأ", () => terminal().includes("عدد(اقرأ())"));
    await sleep(500);
    check(statusKind() === "running", "لم ينتظر البرنامج نهاية الإدخال");
    await click("stdin-close");
    const kind = await waitExit();
    const summary = /نجح: \d+ +\| +فشل: \d+[^\n]*/.exec(terminal())?.[0] ?? "(لا ملخص)";
    // عدد ما ينجح من فحوص البرنامج شأن المجمّع لا المحرر (يتغير مع تطور اللغة)؛ يُذكر في التقرير
    check(/نجح: \d+ +\| +فشل: \d+ +\| +تخطي: 0/.test(terminal()), summary);
    check(kind === "ok" || kind === "warnings", `الحالة ${kind}`);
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
    await runAndWaitStart();
    const kind = await waitExit();
    check(kind === "warnings", `الحالة ${kind}`);
    const err = [...document.querySelectorAll(".seg-stderr")].map((e) => e.textContent).join("");
    check(err.includes("[تحذير دلالي]"), "التحذير غير معروض كـ stderr");
    check([...document.querySelectorAll(".seg-stdout")].some((e) => e.textContent!.includes("5")), "مخرجات البرنامج مفقودة");
    check(q("run-status")!.textContent!.includes("رمز الخروج 0"), "رمز الخروج غير معروض");
  }],

  ["خيارات التشغيل: تُكتشف من المجمّع، و --strict يمنع تنفيذ برنامج فيه تحذير", async () => {
    const supported = (await invoke<{ options: { flag: string }[] }>("compiler_options")).options.map((o) => o.flag);
    const shownFlags = () => [...document.querySelectorAll('[data-testid^="settings-flag-"]')]
      .map((e) => e.getAttribute("data-testid")!.slice("settings-flag-".length));
    const flagBox = (flag: string) => q(`settings-flag-${flag}`) as HTMLInputElement | null;
    await click("settings");
    const flags = await waitFor("خيارات المجمّع في الإعدادات", () => (shownFlags().length ? shownFlags() : null), 8000);
    check(flags.join() === supported.join(), `المعروض ${flags} والمجمّع يعلن ${supported}`);
    check(flags.includes("--strict") && flags.includes("--wrap-overflow"), `ناقص: ${flags}`);
    for (const managed of ["--check", "--fix", "--json", "--stdin", "--list-keywords"]) check(!flags.includes(managed), `${managed} معروض`);
    const debugMem = flagBox("--debug-mem");
    check(Boolean(debugMem) === supported.includes("--debug-mem"), "--debug-mem معروض بلا دعم من المجمّع (أو العكس)");
    if (debugMem) check(debugMem.checked, "--debug-mem غير مفعّل افتراضياً في وضع التطوير");
    check(!flagBox("--strict")!.checked, "--strict مفعّل دون اختيار");
    await shot("settings-options");
    // وسيط حر يديره المحرر: يُرفض عند الحفظ وتبقى النافذة
    await typeInto("settings-extra", "--check");
    await click("settings-save");
    await waitFor("رفض الوسيط", () => q("notice")?.textContent?.includes("يديره المحرر"));
    check(q("settings-modal"), "أُغلقت الإعدادات مع وسيط مرفوض");
    (q("notice")!.querySelector("button") as HTMLButtonElement).click();
    await typeInto("settings-extra", "");
    flagBox("--strict")!.click();
    await sleep(80);
    await click("settings-save");
    await waitFor("إغلاق الإعدادات", () => !q("settings-modal"));

    let kind = "";
    let strictOutput = "";
    let failure: Error | null = null;
    try {
      await openFile("تحذير.م");
      await waitProblems(2, 0);          // الفحص يتبع --strict: التحذيران صارا خطأين
      await runAndWaitStart();
      kind = await waitExit();
      strictOutput = terminal();
    } catch (err) {
      failure = err as Error;            // يُعاد الخيار إلى حاله أولاً كي لا تتأثر الاختبارات التالية
    }

    await click("settings");
    await waitFor("خيارات المجمّع في الإعدادات", () => flagBox("--strict"), 8000);
    check(flagBox("--strict")!.checked, "لم يُحفظ اختيار --strict");
    flagBox("--strict")!.click();
    await sleep(80);
    await click("settings-save");
    await waitFor("إغلاق الإعدادات", () => !q("settings-modal"));
    if (failure) throw failure;
    check(kind === "compile", `مع --strict: الحالة ${kind}`);
    check(/خيارات التشغيل: .*--strict/.test(strictOutput), "الخيارات الممرَّرة غير معروضة");
    check(!/^5$/m.test(strictOutput), "نُفّذ البرنامج مع --strict");
    await waitProblems(0, 2);
    await runAndWaitStart();
    kind = await waitExit();
    check(kind === "warnings", `بلا --strict: الحالة ${kind}`);
    check(/^5$/m.test(terminal()), "لم يُنفَّذ البرنامج بلا --strict");
    return `${flags.join(" ")}${debugMem ? "" : " (لا --debug-mem في المجمّع الحالي)"}`;
  }],

  ["إصلاح الصيغة القديمة: تعديل واحد في المحرر، القرص لا يُمسّ، و Ctrl+Z يتراجع", async () => {
    await openFile("قديم.م");
    const before = editorText();
    const disk = await diskContent("قديم.م");
    await waitFor("تحذيرات الصيغة القديمة", () => (problemsCount()?.[1] ?? 0) > 0, 8000);
    check(q("fix")!.className.includes("btn-fix"), "زر الإصلاح غير مميَّز مع وجود تحذيرات");
    await sleep(800);          // كي لا تُدمج خطوة الإصلاح مع ما قبلها في سجل التراجع
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    const fixed = editorText();
    await waitFor("علامة «غير محفوظ» بعد الإصلاح", () => headerText().includes("غير محفوظ"), 3000);
    check((await diskContent("قديم.م")) === disk, "الإصلاح كتب على الملف");
    const names = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(names.filter((n) => n.startsWith("قديم")).join() === "قديم.م", `ملفات جديدة في المشروع: ${names}`);
    await waitProblems(0, 0, 8000);
    check(terminal().includes("إصلاح الصيغة القديمة") && terminal().includes("Ctrl+Z"), "تقرير الإصلاح غير معروض");
    await shot("fix");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === before, "تراجع واحد لم يُعد النص كله");
    await waitFor("زوال «غير محفوظ» بعد التراجع", () => !headerText().includes("غير محفوظ"), 3000);
    // ملف بلا صيغ قديمة: لا تغيير، والتقرير يقول ذلك
    await openFile("ب.م");
    const clean = editorText();
    await click("fix");
    await waitFor("تقرير بلا إصلاح", () => terminal().includes("لم يتغير شيء"), 10000);
    check(editorText() === clean, "تغيّر ملف بلا صيغ قديمة");
    return `${before.split("\n").filter((l, i) => l !== fixed.split("\n")[i]).length} سطر أُصلح`;
  }],

  // ------------------------------------------------------------ الوحدات والملفات المتعددة (متعدد/)

  ["متعدد: الاستيراد واسم الوحدة والكلمات السياقية تُلوَّن في مواضعها فقط", async () => {
    await openFile("متعدد/12_هياكل.م");
    let all = tokens();
    const has = (text: string, kind: string) => all.some(([t, k]) => t === text && k === kind);
    check(has("استورد", "langKeyword") && has("شكل1", "langModule") && has("شكل2", "langModule"), "سطر الاستيراد أو اسم الوحدة");
    check(has("نقطة", "langType") && has("نقطة", "langCall"), "عضو الوحدة: نوع في موضع النوع ودالة عند الإنشاء");
    const doc = hooks().view()!.state.doc.toString();
    const moduleColor = await colorAt(doc.indexOf("شكل1.نقطة(1"));
    const variableColor = await colorAt(doc.indexOf("ا = شكل1"));
    const typeColor = await colorAt(doc.indexOf("شكل2.نقطة =") + 5);
    check(new Set([moduleColor, variableColor, typeColor]).size === 3, `لون الوحدة غير مميَّز: ${moduleColor} ${variableColor} ${typeColor}`);
    await shot("modules-highlight");
    await openFile("متعدد/اسرار.م");
    all = tokens();
    const kindsOf = (text: string) => [...new Set(all.filter(([t]) => t === text).map(([, k]) => k))].sort().join();
    check(kindsOf("خاص") === "langKeyword,langVariable", `خاص: ${kindsOf("خاص")}`);
    await openFile("متعدد/9_مجلد_فرعي.م");
    all = tokens();
    check(all.some(([t, k]) => t === "باسم" && k === "langKeyword") && all.some(([t, k]) => t === "ه" && k === "langModule"), "باسم والاسم البديل");
    check(!all.some(([, k]) => k === "langInvalid"), "رموز غير صالحة في ملف سليم");
  }],

  ["متعدد: ملفات القبول كلها تُفحص عبر المحرر، وكل تشخيص يُربط بملف موجود", async () => {
    const files = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    const mains = files.filter((n) => /^متعدد\/\d/.test(n));
    check(mains.length >= 11, `ملفات القبول في المشروع: ${mains.length}`);
    for (const main of mains) {
      const content = await diskContent(main);
      const result = await invoke<{ summary: { errors: number; warnings: number }; diagnostics: CompilerDiagnostic[] }>(
        "check_code", { name: main, content, others: [] });
      const problems = buildProblems(main, result.diagnostics, ".م");
      for (const p of problems) {
        check(p.file && files.includes(p.file), `${main}: تشخيص في ملف ليس في المشروع: ${p.label}`);
        for (const r of p.related) check(r.file && files.includes(r.file), `${main}: موضع مرتبط في ملف ليس في المشروع: ${r.label}`);
      }
      // السكربت الخارجي يقارن هذه الأعداد بما يعطيه المجمّع مباشرة على الملفات الأصلية
      await report(`MULTI ${main.slice("متعدد/".length)} ${result.summary.errors} ${result.summary.warnings} ${[...new Set(problems.map((p) => p.file))].sort().join(",")}`);
    }
    return `${mains.length} ملف قبول`;
  }],

  ["متعدد: خطأ داخل مكتبة يظهر عند الاستدعاء، وقائمة المشاكل تفتح سطر المكتبة", async () => {
    await openFile("متعدد/14_خطأ_في_مكتبة.م");
    await waitProblems(2, 0, 8000);
    let diags = await waitFor("علامات الملف الرئيسي", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    check(diags.map((d) => d.text).join() === "اول_زائد_واحد,عميقة" && diags.every((d) => d.severity === "error"), JSON.stringify(diags));
    check(diags.every((d) => d.message.includes("في عامة.م، سطر 3")), "ملاحظة سطر المكتبة غير معروضة مع الخطأ");
    await click("problems");
    const rows = await waitFor("قائمة المشاكل", () => {
      const r = [...document.querySelectorAll('[data-testid="problem"]')];
      return r.length === 2 ? r : null;
    });
    check(rows.every((r) => r.getAttribute("data-file") === "متعدد/14_خطأ_في_مكتبة.م" && r.textContent!.includes("14_خطأ_في_مكتبة.م")), "اسم الملف غير معروض في قائمة المشاكل");
    const related = [...document.querySelectorAll<HTMLElement>('[data-testid="problem-related"]')];
    check(related.length === 2 && related.every((r) => r.getAttribute("data-file") === "متعدد/عامة.م" && r.getAttribute("data-line") === "3"), "الموضع المرتبط في المكتبة غير معروض");
    await shot("problems-panel");
    related[0].click();
    await waitFor("فتح المكتبة", () => headerText().includes("متعدد/عامة.م") && hooks().view());
    await waitFor("المؤشر عند سطر المكتبة", () => cursorLineCol()[0] === 3, 3000);
    // في المكتبة: ملاحظة على السطر الذي سبّب الخطأ، وقائمة المشاكل ما زالت تعرض خطأي البرنامج
    diags = await waitFor("علامات المكتبة", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 8000);
    check(diags.every((d) => d.severity === "info" && d.text === "ارجع ق[0] + 1" && d.message.includes("14_خطأ_في_مكتبة.م:")), JSON.stringify(diags));
    await waitProblems(2, 0, 8000);
    await shot("library-note");
    // والعودة من القائمة إلى موضع الاستدعاء
    (document.querySelector('[data-testid="problem"] .problem-main') as HTMLElement).click();
    await waitFor("العودة للرئيسي", () => headerText().includes("14_خطأ_في_مكتبة.م") && hooks().view());
    await waitFor("المؤشر عند الاستدعاء", () => cursorLineCol().join(":") === "4:6", 3000);

    // خطأ في الملف المستورد نفسه: يظهر عند سطر الاستيراد في الرئيسي، وفي ملفه
    await openFile("متعدد/6_مكتبه_سيئة.م");
    await waitProblems(1, 0, 8000);
    diags = await waitFor("علامة سطر الاستيراد", () => (editorDiagnostics().length === 1 ? editorDiagnostics() : null), 3000);
    check(diags[0].severity === "error" && diags[0].text === "استورد مكتبه_سيئة" && diags[0].message.includes("مكتبه_سيئة.م:5"), JSON.stringify(diags));
    (document.querySelector('[data-testid="problem"] .problem-main') as HTMLElement).click();
    await waitFor("فتح الملف المستورد", () => headerText().includes("متعدد/مكتبه_سيئة.م") && hooks().view());
    await waitFor("المؤشر عند الجملة التنفيذية", () => cursorLineCol()[0] === 5, 3000);
    diags = await waitFor("علامة الملف المستورد", () => (editorDiagnostics().length === 1 ? editorDiagnostics() : null), 8000);
    check(diags[0].severity === "error" && diags[0].message.includes("برنامج لا مكتبة"), JSON.stringify(diags));
    await click("problems");
    await waitFor("إخفاء القائمة", () => !q("problems-panel"));
  }],

  ["متعدد: استيراد ملف مفتوح معدّل غير محفوظ يُرى في الفحص، والقرص لا يُمسّ", async () => {
    await openFile("متعدد/مكتبه.م");
    const library = editorText();
    const libraryDisk = await diskContent("متعدد/مكتبه.م");
    await setEditorText(library + "\nداله لم_تُحفظ_بعد(س عدد) عدد:\n    ارجع س * 2\n");
    await openFile("متعدد/1_رئيسي.م");
    const main = editorText();
    await waitProblems(0, 0, 8000);
    await setEditorText(main + "اطبع(لم_تُحفظ_بعد(4), \" \", مكتبه.لم_تُحفظ_بعد(1))\n");
    await sleep(1600);
    await waitProblems(0, 0, 8000);
    check((await diskContent("متعدد/مكتبه.م")) === libraryDisk, "الفحص كتب المكتبة على القرص");
    // الإكمال يرى العضو غير المحفوظ أيضاً
    cursorToEnd();
    await typeText("س = مكتبه.");
    const labels = await completionLabels();
    check(labels.includes("لم_تُحفظ_بعد") && labels.includes("مربع"), `أعضاء الوحدة: ${labels}`);
    // التراجع عن تعديل المكتبة: يظهر الخطأ في الرئيسي
    await openFile("متعدد/مكتبه.م");
    await setEditorText(library);
    await openFile("متعدد/1_رئيسي.م");
    await setEditorText(main + "اطبع(لم_تُحفظ_بعد(4))\n");
    await waitFor("خطأ الدالة التي زالت", () => (problemsCount()?.[0] ?? 0) >= 1, 8000);
    await setEditorText(main);
    await waitProblems(0, 0, 8000);
  }],

  ["متعدد: الإكمال بعد «وحدة.» وبعد «استورد» والنوع المؤهَّل", async () => {
    await openFile("متعدد/1_رئيسي.م");
    const main = editorText();
    await setEditorText("استورد اسرار\nس = اسرار.");
    cursorToEnd();
    let labels = await completionLabels();
    check(labels.includes("علنية") && labels.includes("حد_علني"), `أعضاء اسرار: ${labels}`);
    for (const hidden of ["مساعدة", "حد_سري", "داخلي"]) check(!labels.includes(hidden), `عضو خاص في الإكمال: ${hidden}`);
    await shot("module-members");
    await setEditorText("استورد شكل1\nاستورد شكل2\nب شكل2.");
    cursorToEnd();
    labels = await completionLabels();
    check(labels.join() === "نقطة", `النوع المؤهَّل: ${labels}`);
    await setEditorText("استورد ");
    cursorToEnd();
    labels = await completionLabels();
    for (const name of ["مكتبه", "اسرار", "مشتركة", "ادوات/هندسة"]) check(labels.includes(name), `ناقص بعد استورد: ${name} (${labels})`);
    check(!labels.includes("1_رئيسي") && !labels.includes("اطبع"), `غير الوحدات بعد استورد: ${labels}`);
    await setEditorText(main);
  }],

  ["متعدد: خطأ تشغيل داخل مكتبة يعرض ملفها وسطرها، والرابط يفتح الملف الصحيح", async () => {
    await openFile("متعدد/15_خطأ_تشغيل_في_مكتبة.م");
    await runAndWaitStart();
    const kind = await waitExit();
    check(kind === "runtime", `الحالة ${kind}`);
    check(q("main-file")!.textContent!.includes("15_خطأ_تشغيل_في_مكتبة.م"), "الملف الرئيسي غير معروض");
    const link = await waitFor("رابط ملف المكتبة", () =>
      [...document.querySelectorAll<HTMLElement>(".out-link")].find((e) => e.getAttribute("data-file") === "عامة.م"));
    check(link.textContent === "عامة.م:5:12", `نص الرابط: ${link.textContent}`);
    await shot("runtime-in-library");
    link.click();
    await waitFor("فتح المكتبة من الرابط", () => headerText().includes("متعدد/عامة.م") && hooks().view());
    await waitFor("المؤشر عند سطر الخطأ", () => cursorLineCol().join(":") === "5:12", 3000);
    // خطأ ترجمة: رابط موضع الاستدعاء يعود للرئيسي، ورابط الملاحظة يذهب للمكتبة
    await openFile("متعدد/14_خطأ_في_مكتبة.م");
    await runAndWaitStart();
    check((await waitExit()) === "compile", "الحالة");
    const links = [...document.querySelectorAll<HTMLElement>(".out-link")].map((e) => `${e.getAttribute("data-file")}:${e.getAttribute("data-line")}`);
    check(links.join() === "14_خطأ_في_مكتبة.م:4,عامة.م:3,14_خطأ_في_مكتبة.م:5,عامة.م:3", `روابط المخرجات: ${links}`);
    [...document.querySelectorAll<HTMLElement>(".out-link")][1].click();
    await waitFor("فتح المكتبة من الملاحظة", () => headerText().includes("متعدد/عامة.م") && hooks().view());
    await waitFor("المؤشر عند سطر الملاحظة", () => cursorLineCol()[0] === 3, 3000);
    [...document.querySelectorAll<HTMLElement>(".out-link")][2].click();
    await waitFor("العودة للرئيسي من الرابط", () => headerText().includes("14_خطأ_في_مكتبة.م") && hooks().view());
    await waitFor("المؤشر عند الاستدعاء الثاني", () => cursorLineCol().join(":") === "5:11", 3000);
  }],

  ["متعدد: «إصلاح الصيغة القديمة» على ملف مستورَد يعمل على ذلك الملف", async () => {
    await openFile("متعدد/قديمه.م");
    const before = editorText();
    const disk = await diskContent("متعدد/قديمه.م");
    await waitFor("تحذيرات المكتبة القديمة", () => (problemsCount()?.[1] ?? 0) >= 2, 8000);
    await sleep(800);
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    check(editorText().includes("ا عدد = 0") && editorText().includes("ب عدد = 0"), `الناتج: ${editorText()}`);
    check((await diskContent("متعدد/قديمه.م")) === disk, "الإصلاح كتب على ملف المكتبة");
    const names = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(names.filter((n) => n.includes("قديمه")).join() === "متعدد/قديمه.م", `ملفات جديدة: ${names.filter((n) => n.includes("قديمه"))}`);
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === before, "تراجع واحد لم يُعد نص المكتبة");
    // ملف يستورد غيره بمسار نسبي: الإصلاح يجد ما يستورده (يعمل في نسخة فيها المشروع كله)
    await openFile("متعدد/ادوات/هندسة.م");
    await waitProblems(0, 0, 8000);
    const nested = editorText();
    await click("fix");
    await waitFor("تقرير إصلاح ملف في مجلد فرعي", () => /هندسة\.م: لا صيغ قديمة/.test(terminal()), 10000);
    check(editorText() === nested, "تغيّر ملف بلا صيغ قديمة");
  }],

  ...terminalTests,
  ["العودة إلى لوحة المخرجات", async () => {
    if (!q("terminal-panel")!.hidden) await click("toggle-terminal");
    await waitFor("لوحة المخرجات", () => q("terminal-body"));
  }],

  ["برنامج ينهار بعد أن طبع أسطراً: الأسطر والخطأ معاً", async () => {
    await openFile("انهيار.م");
    await runAndWaitStart();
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
    await runAndWaitStart();
    const kind = await waitExit();
    check(kind === "compile", `الحالة ${kind}`);
    check(terminal().includes("[خطأ دلالي]") && terminal().includes("تلميح"), "رسالة الخطأ ناقصة");
    check(q("run-status")!.textContent!.includes("رمز الخروج 2"), q("run-status")!.textContent!);
  }],

  ["الحفظ: علامة «غير محفوظ» و Ctrl+S", async () => {
    await openFile("ا.م");
    const original = editorText();
    await setEditorText(original + "# تعليق جديد\n");
    await waitFor("علامة «غير محفوظ» في العنوان", () => headerText().includes("غير محفوظ"), 3000);
    await waitFor("علامة «غير محفوظ» في القائمة", () => q("file-ا.م")!.textContent!.includes("●"), 3000);
    check(!(await diskContent("ا.م")).includes("تعليق جديد"), "كُتب قبل الحفظ");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("زوال العلامة", () => !headerText().includes("غير محفوظ"));
    check((await diskContent("ا.م")).includes("تعليق جديد"), "لم يُكتب على القرص");
  }],

  ["سجل تراجع مستقل لكل ملف", async () => {
    await openFile("ا.م");
    const a0 = editorText();
    await sleep(800);     // تعديلات المحرر المتقاربة زمنياً تُدمج في خطوة تراجع واحدة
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
    // تراجعات إضافية تعود في تاريخ ا نفسه (تعديل الاختبار السابق) ولا تجلب نص ملف آخر أبداً
    for (let i = 0; i < 5; i++) {
      undo(hooks().view()!);
      await sleep(60);
      check(editorText().startsWith("# ملف ا") && !editorText().includes("ملف ب"), `نص غريب داخل ا: ${JSON.stringify(editorText())}`);
    }
    await setEditorText(a0);
    await openFile("ب.م");
    check(editorText() === b0 + "# تعديل في ب\n", "ضاع تعديل ب");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === b0, "التراجع في ب لم يُرجع نصه الأصلي");
    for (let i = 0; i < 5; i++) {
      undo(hooks().view()!);
      await sleep(60);
      check(editorText() === b0 && !editorText().includes("ملف ا"), "نص ا ظهر داخل ب");
    }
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
      const tail = JSON.stringify(terminal().slice(-300));
      await report(`FAIL ${name} — ${(err as Error).message} [الحالة=${statusKind()}، حقل الإدخال=${JSON.stringify((q("stdin-input") as HTMLInputElement | null)?.value)}، آخر المخرجات=${tail}]`);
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
    await sleep(2000);    // مهلة لالتقاط صورة النافذة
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
