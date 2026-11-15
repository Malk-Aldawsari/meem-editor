// اختبار تشغيل آلي للمحرر: يقود الواجهة الحقيقية (نقر الأزرار والكتابة) داخل التطبيق نفسه
// ويسجل النتائج عبر الأمر e2e_report. لا يُحمَّل إلا في وضع التطوير مع VITE_E2E=1:
//
//   MCE_E2E_LOG=سجل.log MCE_CONFIG_DIR=مجلد_مؤقت VITE_E2E=1 VITE_E2E_PROJECT=مشروع_منسوخ npm run tauri dev
//
// المشروع يجب أن يكون نسخة مؤقتة (الاختبار يكتب ملفات فيه). الأسطر "WAIT ..." في السجل
// تنتظر تعديلاً خارجياً على الملف المذكور يجريه سكربت الاختبار من خارج التطبيق.
import { invoke } from "@tauri-apps/api/core";
import { readText as readClipboard } from "@tauri-apps/plugin-clipboard-manager";
import type { Settings } from "../types";
import { SHORTCUTS } from "../shortcuts";
import { undo } from "@codemirror/commands";
import { acceptCompletion, completionStatus, currentCompletions, setSelectedCompletion, startCompletion } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { forEachDiagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { commonTypes, type LanguageTables } from "../language/info";
import { CompilerDiagnostic } from "../language/diagnostics";
import { Problem, buildProblems } from "../language/problems";
import { bidiOnly, bidiTests } from "./bidi";
import { buildOnly } from "./build";
import { bundleOnly, bundleTests } from "./bundle";
import { explorerOnly, explorerTests } from "./explorer";
import { problemsOnly } from "./problems";
import { rtlOnly, rtlTests } from "./rtl";
import { clear as clearTerminal, cursorLine as termCursorLine, exitKind, key as termKey, screenText, send as termSend, showTerminal, terminalTests } from "./terminal";

interface Hooks {
  openProject: (dir: string) => Promise<void>;
  explorer: () => { reveal: (path: string) => Promise<void> } | null;
  view: () => EditorView | null;
  tables: () => LanguageTables;
  problems: () => { name: string; items: Problem[] } | null;
  settings: () => Settings | null;
}

export const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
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


/** يستبدل نص المحرر بمعاملة مستخدم عادية (تدخل سجل التراجع وتُطلق onChange). */
export async function setEditorText(text: string) {
  const view = await waitFor("المحرر", () => hooks().view());
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  await sleep(80);
}

export const editorText = () => hooks().view()?.state.doc.toString() ?? "";
const terminal = () => screenText();
const infoText = () => q("info")?.textContent ?? "";
const statusKind = () => q("run-status")?.getAttribute("data-kind") ?? "";
const headerText = () => q("header-file")?.textContent ?? "";

/** يفتح ملفاً من الشجرة بنقر مزدوج على صفه (تبويب دائم)، بعد كشفه (فتح مجلداته والتمرير إليه). */
export async function openFile(name: string) {
  await hooks().explorer()!.reveal(name);
  const row = await waitFor(`صف ${name} في الشجرة`, () => q(`file-${name}`));
  row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await waitFor(`فتح ${name}`, () => headerText().includes(name) && hooks().view());
  await sleep(120);
}

/** يكتب اسماً في حقل التسمية داخل الشجرة ويثبّته بـ Enter. */
async function commitTreeName(name: string) {
  await typeInto("tree-input", name);
  q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  await waitFor("إغلاق حقل التسمية", () => !q("tree-input"));
}

/** ينشئ ملفاً من الشجرة (زر «ملف جديد» ثم الاسم في مكانه)، ومجلداته قبله إن لزم. */
async function newFile(name: string) {
  const parts = name.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    if (await invoke("tree_list", { dir, hidden: true }).then(() => true, () => false)) continue;
    if (i > 1) await hooks().explorer()!.reveal(parts.slice(0, i - 1).join("/"));
    else q("file-tree")!.click();
    await click("tree-new-folder");
    await commitTreeName(parts[i - 1]);
    await waitFor(`مجلد ${dir}`, () => q(`dir-${dir}`));
  }
  if (parts.length > 1) await hooks().explorer()!.reveal(parts.slice(0, -1).join("/"));
  else q("file-tree")!.click();
  await sleep(80);
  await click("new-file");
  await commitTreeName(parts[parts.length - 1]);
  await waitFor(`إنشاء ${name}`, () => headerText().includes(name) && hooks().view());
}

async function runAndWaitStart() {
  // شاشة نظيفة قبل كل تشغيل، كي يخص ما يُقرأ منها هذا التشغيل وحده
  await showTerminal();
  if (statusKind() !== "running") await clearTerminal();
  await click("run");
  await waitFor("بدء التشغيل", () => statusKind() === "running");
}

/** ينتظر عودة سطر الصدفة بعد التشغيل، ثم يسأل الصدفة عن رمز خروج الأمر ويصنّفه (كما في عقد المجمّع). */
async function waitExit(timeoutMs = 30000): Promise<string> {
  await waitFor("انتهاء التشغيل", () => statusKind() === "finished", timeoutMs);
  const warned = /\[تحذير/.test(screenText());
  return exitKind(warned);
}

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
  // التلوين يلحق بالتمرير بعد لحظة: السطر الذي لم يُلوَّن بعد نصه مباشرة في ‎.cm-line‎ (لون النص الافتراضي)
  for (let attempt = 0; ; attempt++) {
    const start = view.coordsAtPos(pos, 1)!;
    const end = view.coordsAtPos(pos + 1, -1)!;
    const el = document.elementFromPoint((start.left + end.left) / 2, (start.top + start.bottom) / 2);
    if (el && !el.classList.contains("cm-line") && el.closest(".cm-content")) return getComputedStyle(el).color;
    if (attempt >= 25) {
      if (!el) throw new Error(`لا عنصر مرسوم عند الموضع ${pos}`);
      return getComputedStyle(el).color;
    }
    await sleep(100);
  }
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

// برنامج يستعمل قائمة بعد تحريرها عبر اسم آخر: E0429 بموضعي الإنشاء (2) والتحرير (4)
const USE_AFTER_FREE = "# قائمة تُستعمل بعد تحريرها عبر اسم آخر\nق = [1, 2, 3]\nب = ق\nحرر(ق)\nج = [7, 6, 5]\nاطبع(ب[0], \" \", طول(ب))\n";

// ------------------------------------------------------------ لاختبارات الاختصارات
const SHORTCUT_SAMPLE = "س = 1\nص = س + 1\nاطبع(س، ص)\n";
let shortcutOriginal = "";
/** ضغطة مفتاح في المحرر (keymap في CodeMirror يقرأ key والمعدّلات). */
async function editorKey(key: string, mods: KeyboardEventInit = {}) {
  hooks().view()!.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));
  await sleep(80);
}
/** ضغطة مفتاح في حقل من لوحة البحث. */
async function fieldKey(field: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
  // لوحة البحث تعرف Enter بـ keyCode (13)
  const keyCode = key === "Enter" ? 13 : key === "Escape" ? 27 : 0;
  field.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, which: keyCode, bubbles: true, cancelable: true, ...mods }));
  await sleep(80);
}
/** يكتب في حقل من لوحة البحث (تقرأه اللوحة عند change وkeyup). */
function setSearchField(field: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
  field.dispatchEvent(new Event("change", { bubbles: true }));
  field.dispatchEvent(new KeyboardEvent("keyup", { key: "x", bubbles: true }));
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
  await waitFor("ظهور الإكمال", () => completionStatus(view.state) === "active", 10000);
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

/** قائمة المشاكل مفتوحة/مغلقة أياً كانت حالتها (المحرر يفتحها وحده بعد خطأ تشغيل، فالنقر الأعمى قد يغلقها). */
async function openProblems() {
  if (!q("problems-panel")) await click("problems");
  await waitFor("ظهور قائمة المشاكل", () => q("problems-panel"), 3000);
}
async function closeProblems() {
  if (q("problems-panel")) await click("problems");
  await waitFor("إخفاء قائمة المشاكل", () => !q("problems-panel"), 3000);
}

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
    const absent: string[] = [];
    const expect = (text: string, shortKind: string, alternative?: string) => {
      const kind = "lang" + shortKind[0].toUpperCase() + shortKind.slice(1);
      const other = alternative ? "lang" + alternative[0].toUpperCase() + alternative.slice(1) : null;
      // كلمة لا يحويها برنامج المجمّع أصلاً (بلا_افتراضي ترويسة وحدة تغيّر معناها كله): تُذكر ولا تُعدّ خطأ تلوين
      if (!kindsOf.has(text)) return void absent.push(text);
      if (!kindsOf.get(text)!.has(kind) && !(other && kindsOf.get(text)!.has(other))) {
        missing.push(`${text}→${kind} (وُجد: ${[...(kindsOf.get(text) ?? [])].join("/") || "لا شيء"})`);
      }
    };
    for (const kw of info.keywords) {
      for (const w of [kw.word, ...kw.aliases]) expect(w, kw.kind === "logic" ? "logicOperator" : "keyword");
    }
    expect("غير ذلك", "keyword");
    const constantWords = new Set(info.constants.map((c) => c.word));
    // لاشيء: ثابت ونوع. ونوع هو كلمة محجوزة أيضاً (خطأ: قيمة خطأ.اسم) قد لا يرد في البرنامج إلا كلمةً
    const reserved = (w: string) => info.keywords.some((k) => k.word === w && !k.contextual);
    // ونوع هو دالة تحويل أيضاً (منذ 0.12: عدد8(100)) قد لا يرد في البرنامج إلا استدعاءً
    const builtinNames = new Set(info.builtins.flatMap((b) => [b.name, ...b.aliases]));
    for (const t of info.types) {
      if (!constantWords.has(t.word)) expect(t.word, "type", reserved(t.word) ? "keyword" : builtinNames.has(t.word) ? "builtin" : undefined);
    }
    for (const c of info.constants) expect(c.word, "constant");
    for (const b of info.builtins) for (const n of [b.name, ...b.aliases]) expect(n, "builtin");
    // العامل المهجور («..») قد لا يبقى في الملف المرجعي: يُفحص تصنيفه إن وُجد فيه فقط
    const deprecatedOperator = (op: { symbol: string; description?: string }) => /مهجور/.test(op.description ?? "") && !editorText().includes(` ${op.symbol} `);
    for (const op of info.operators) if (!/^[\u0600-\u06FF]+$/.test(op.symbol) && !deprecatedOperator(op)) expect(op.symbol, "operator");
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
    // «خطأ» اسم عادي في برنامج المجمّع قبل 0.7.0، وكلمة محجوزة منذ 0.7.0 (قيمة خطأ.اسم)
    if (!info.keywords.some((k) => k.word === "خطأ")) {
      check([...kindsOf.get("خطأ")!].join() === "langVariable", `خطأ لُوّنت ككلمة من اللغة: ${[...kindsOf.get("خطأ")!]}`);
    }
    if (absent.length) await report(`NOTE كلمات لا يحويها كل_اللغة.م: ${absent.join("، ")}`);
    // «عام» سياقية حتى 0.10 (مفتاحية في التصريح ومتغير خارجه)، ومحجوزة منذ 0.11 (مفتاحية حيث وردت)
    if (info.keywords.find((k) => k.word === "عام")?.contextual) {
      check(kindsOf.get("عام")?.has("langVariable") && kindsOf.get("عام")?.has("langKeyword"), "عام: يجب أن تكون مفتاحية في التصريح ومتغيراً خارجه");
    } else {
      check([...(kindsOf.get("عام") ?? [])].join() === "langKeyword", `عام: ${[...(kindsOf.get("عام") ?? [])]}`);
    }
    // نوع العدد الصحيح (عدد حتى 0.11، عدد64 منذ 0.12): نوع في التصريح ودالة تحويل عند الاستدعاء
    const intName = commonTypes(hooks().tables()).int ?? "عدد";
    check(kindsOf.get(intName)?.has("langBuiltin") && kindsOf.get(intName)?.has("langType"), `${intName}: نوع في التصريح ودالة عند الاستدعاء`);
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
    // نص الصيغة من وصف المجمّع نفسه (منذ 0.7.0 فيها مخصص اختياري)
    const usage = hooks().tables().builtins.get("قص")!.usage.split("   ")[0];
    check(tip.includes(usage) && tip.includes("قص(النص, البداية"), `التلميح: ${tip} (المتوقع: ${usage})`);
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
    // نوع الحقل كما يصفه المجمّع (عدد حتى 0.11، عدد64 منذ 0.12)
    const intType = commonTypes(hooks().tables()).int;
    check(editorText() === `هيكل الاسم:\n    حقل ${intType}`, `القالب أدرج: ${JSON.stringify(editorText())}`);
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
    await click("problems");
    await click("problems");
    await sleep(200);
    check(editorDiagnostics().length === 1, "اختفت العلامات بعد إعادة رسم الواجهة");
    check(diags[0].message.includes("غير معرف") && diags[0].message.includes("تلميح:"), diags[0].message);
    check(document.querySelector(".cm-lintRange-error") && document.querySelector(".cm-lint-marker-error"), "لا علامة خطأ مرسومة");
    const before = await diskContent("خطأ_كود.م");

    const t0 = Date.now();
    // تحذير يبقى تحذيراً في كل إصدار: تعريف يحجب اسماً مستورداً (E0271). («تعبير بلا عمل» كان تحذيراً وصار خطأ في 0.17.)
    const { float: floatType } = commonTypes(hooks().tables());
    await setEditorText(`استورد رياضيات\nاطبع("لا يُنفَّذ")\nقيمة = 5\nداله جذر(س ${floatType}) ${floatType}:\n    ارجع س\nاطبع(قيمه + 1)\n`);
    await sleep(500);
    check(problemsCount()![0] === 1 && problemsCount()![1] === 0, "فُحص قبل مرور ثانية من التوقف عن الكتابة");
    await waitProblems(1, 1);
    const waited = Date.now() - t0;
    diags = await waitFor("علامات المحرر", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    const error = diags.find((d) => d.severity === "error")!;
    const warning = diags.find((d) => d.severity === "warning")!;
    check(error.text === "قيمه" && error.message.includes("هل تقصد 'قيمة'؟"), JSON.stringify(error));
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
];

/** الوحدات القياسية والدوال الجديدة وأخطاء الترجمة الجديدة (المجمّع 0.5.2): كل ما يُعرض مأخوذ من المجمّع. */
const stdlibTests: Test[] = [
  ["الوحدات والدوال الجديدة: التلوين والإكمال والتشخيص من المجمّع (نظام، ملفات، عشوائي، رياضيات، انتهى_الدخل)", async () => {
    await openFile("وحدات_قياسية.م");
    const program = editorText();
    await waitProblems(0, 0, 20000);
    const imported = ["نظام", "ملفات", "عشوائي", "رياضيات"];
    // الوحدات كما يعلنها المجمّع (--list-modules): الأربع قياسية
    const found = await invoke<{ modules: { name: string; origin: string }[] }>("available_modules", { name: "وحدات_قياسية.م" });
    const standard = found.modules.filter((m) => m.origin === "standard").map((m) => m.name);
    for (const module of imported) check(standard.includes(module), `ليست وحدة قياسية عند المجمّع: ${module} (${standard})`);
    // التلوين: اسم الوحدة وحدة، والدالة المدمجة الجديدة مدمجة (من --list-keywords)
    const all = tokens();
    const kinds = (text: string) => [...new Set(all.filter(([t]) => t === text).map(([, k]) => k))].join();
    for (const module of imported) check(kinds(module) === "langModule", `تصنيف ${module}: ${kinds(module)}`);
    check(hooks().tables().builtins.has("انتهى_الدخل"), "المجمّع لا يعلن انتهى_الدخل في builtins");
    check(kinds("انتهى_الدخل") === "langBuiltin", `تصنيف انتهى_الدخل: ${kinds("انتهى_الدخل")}`);
    const moduleColor = await colorAt(program.indexOf("نظام.مؤقت"));
    const builtinColor = await colorAt(program.indexOf("انتهى_الدخل()"));
    const variableColor = await colorAt(program.indexOf("وسائطي ="));
    check(new Set([moduleColor, builtinColor, variableColor]).size === 3, `ألوان غير مميَّزة: ${moduleColor} ${builtinColor} ${variableColor}`);
    // التشخيص: عضو لا تحويه الوحدة، وإسناد إلى ثابت وحدة، بموضعهما
    await setEditorText(program.replace("نظام.انهِ(0)", "نظام.غير_موجودة()\nرياضيات.باي = 3.0"));
    await waitProblems(2, 0, 15000);
    await waitFor("تشخيصا الوحدات في المحرر", () => editorDiagnostics().filter((d) => d.severity === "error").length === 2, 8000);
    const diags = editorDiagnostics().filter((d) => d.severity === "error");
    const missing = diags.find((d) => d.message.includes("لا تحوي"));
    const assigned = diags.find((d) => d.message.includes("رياضيات.باي"));
    check(missing?.text === "غير_موجودة", `موضع العضو المجهول: ${JSON.stringify(diags)}`);
    check(assigned && editorText().slice(0, assigned.from).split("\n").length === program.split("\n").length, `موضع الإسناد إلى الثابت: ${JSON.stringify(assigned)}`);
    hooks().view()!.dispatch({ effects: EditorView.scrollIntoView(missing.from, { y: "center" }) });
    await sleep(300);
    await shot("n1-stdlib-diagnostics");
    // الإكمال: أعضاء كل وحدة من --list-module
    const expected: Record<string, string[]> = {
      نظام: ["وسائط", "بيئة", "انهِ", "الوقت", "مؤقت"],
      ملفات: ["اقرأ_ملف", "اكتب_ملف", "الحق_بملف", "يوجد_ملف"],
      عشوائي: ["بذرة", "صحيح", program.includes("عشوائي.نسبة") ? "نسبة" : "كسر"],
      رياضيات: ["جذر", "اس", "قرب", "قاسم_مشترك", "باي", "اويلر"],
    };
    const counts: string[] = [];
    for (const module of imported) {
      await setEditorText(program);
      cursorToEnd();
      await typeText(`\nس = ${module}.`);
      const labels = await completionLabels();
      for (const member of expected[module]) check(labels.includes(member), `ناقص في إكمال ${module}: ${member} (${labels})`);
      check(!labels.includes("اطبع") && !labels.includes("اذا"), `كلمات اللغة بين أعضاء ${module}`);
      counts.push(`${module} ${labels.length}`);
    }
    await shot("n2-stdlib-completion");
    // بعد «استورد»: الوحدات القياسية كلها؛ وفي أول الجملة: الدالة المدمجة الجديدة
    await setEditorText("استورد ");
    cursorToEnd();
    let labels = await completionLabels();
    for (const module of standard) check(labels.includes(module), `ناقص بعد استورد: ${module} (${labels})`);
    await setEditorText("س = 1\n");
    cursorToEnd();
    await typeText("انت");
    labels = await completionLabels();
    check(labels.includes("انتهى_الدخل"), `انتهى_الدخل ليست في الإكمال: ${labels}`);
    await setEditorText(program);
    await waitProblems(0, 0, 15000);
    return counts.join("، ");
  }],

  ["أخطاء الترجمة الجديدة: حالات على كسر، حقل بلا قيمة افتراضية بعد حقل له قيمة، وحدة ليست UTF-8: تشخيص بموضعه", async () => {
    await openFile("ا.م");
    const original = editorText();
    const at = (d: { from: number }) => { const line = hooks().view()!.state.doc.lineAt(d.from); return `${line.number}:${d.from - line.from + 1}`; };
    const only = async (what: string) => {
      await waitProblems(1, 0, 15000);
      // عدّاد المشاكل يسبق رسم التشخيص في المحرر بلحظة
      await waitFor(`تشخيص في المحرر: ${what}`, () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
      const errors = editorDiagnostics().filter((d) => d.severity === "error");
      check(errors.length === 1, `${what}: ${JSON.stringify(errors)}`);
      return errors[0];
    };
    // 1) حالات على كسر: الخطأ عند المتغير في سطر «حالات»
    await setEditorText('س = 1.5\nحالات س:\n    حاله 1.5:\n        اطبع("ا")\n    حاله _:\n        اطبع("ب")\n');
    const cases = await only("حالات على كسر");
    check(cases.message.includes("كسر") && cases.message.includes("حالات") && at(cases) === "2:7" && cases.text === "س", `حالات على كسر: ${at(cases)} ${JSON.stringify(cases)}`);
    check(cases.message.includes("قارن بـ"), `تلميح المجمّع غير معروض: ${cases.message}`);
    await openProblems();
    const rowsText = () => [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')].map((r) => r.textContent).join(" | ");
    const row = await waitFor("صف المشكلة", () => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')];
      return rows.length === 1 ? rows[0] : null;
    }).catch(() => { throw new Error(`صفوف القائمة ليست صفاً واحداً: ${rowsText()}`); });
    check(row.textContent!.includes("ا.م:2:7"), row.textContent!);
    await shot("n3-cases-on-float");
    // 2) حقل بلا قيمة افتراضية بعد حقل له قيمة: الخطأ عند اسم الحقل
    const intType = commonTypes(hooks().tables()).int;
    await setEditorText(`هيكل نقطة:\n    س ${intType} = 1\n    ص ${intType}\nاطبع(1)\n`);
    await waitFor("تشخيص الحقل", () => editorDiagnostics().some((d) => d.message.includes("بلا قيمة افتراضية")), 15000);
    const field = await only("حقل بلا قيمة افتراضية");
    check(at(field) === "3:5" && field.text === "ص" && field.message.includes("'س'"), `الحقل: ${at(field)} ${JSON.stringify(field)}`);
    await waitFor("صف الحقل", () => document.querySelector<HTMLElement>('[data-testid="problem"]')?.textContent?.includes("ا.م:3:5"));
    await shot("n4-field-default-order");
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    // 3) استيراد وحدة ليست UTF-8: الخطأ عند سطر الاستيراد، والملف نفسه لا يُفتح نصاً
    await openFile("ترميز/يستورد.م");
    const encoding = await only("وحدة ليست UTF-8");
    check(encoding.message.includes("مكسور.م") && encoding.message.includes("UTF-8") && at(encoding) === "1:1", `الترميز: ${at(encoding)} ${JSON.stringify(encoding)}`);
    await waitFor("صف الترميز", () => document.querySelector<HTMLElement>('[data-testid="problem"]')?.textContent?.includes("يستورد.م:1:1"));
    await shot("n5-import-not-utf8");
    const refused = await invoke("read_file", { name: "ترميز/مكسور.م" }).then(() => "", (e) => String(e));
    check(refused.includes("UTF-8"), `فتح ملف ليس UTF-8: ${refused}`);
    await closeProblems();
    return `${cases.message.slice(0, 40)} · ${field.message.slice(0, 40)} · ${encoding.message}`;
  }],

  // ------------------------------------------------------------ المجمّع 0.6.0

  ["تجاوز المكدس (0.6.0): رمز 3 ورسالة بلا دالة ولا سطر؛ زر التشغيل والطرفية لا يعلقان، والتشغيل التالي يعمل", async () => {
    await openFile("مكدس.م");
    const started = Date.now();
    await runAndWaitStart();
    check((await waitExit(60000)) === "runtime", "رمز الخروج ليس 3");
    // خطأ تشغيل بلا موضع (E0342): في القائمة وفي العدّاد للملف كله
    await waitFor("العدّاد يحسب تجاوز المكدس", () => problemsCount()?.[0] === 1, 5000).catch(() => {
      throw new Error(`العدّاد بعد تجاوز المكدس: ${problemsCount()}`);
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const text = terminal();
    // الوسم بمعرّف الرسالة منذ 0.8.0: [خطأ تشغيل E0xxx]
    check(/\[خطأ تشغيل( E\d{4})?\]/.test(text) && text.includes("تجاوز عمق العودية"), `رسالة تجاوز المكدس: ${text.slice(-300)}`);
    check(!q("run")!.hasAttribute("disabled") && statusKind() === "finished", `زر التشغيل أو الحالة بعد الانتهاء: ${statusKind()}`);
    // شريط الحالة يقول «انتهى التشغيل» أياً كان رمز الخروج (كما لكل خطأ تشغيل)؛ الرمز 3 تحقق منه exitKind أعلاه
    // رسالة بلا موضع: لا رابط وهمي في الطرفية
    check(![...document.querySelectorAll<HTMLElement>(".tlink")].some((l) => l.dataset.file === "مكدس.م"), "رابط بلا موضع");
    await shot("p1-stack-overflow");
    const shown = q("run-status")!.textContent;
    await openFile("عربي.م");
    await runAndWaitStart();
    check((await waitExit()) === "ok", "التشغيل بعد تجاوز المكدس");
    check(/^مرحبا بالعالم$/m.test(terminal()), "ناتج التشغيل التالي");
    return `${seconds} ث حتى عودة الصدفة؛ الحالة «${shown}»`;
  }],

  ["ملف ليس UTF-8 (0.6.0): فتحه يعرض تشخيص المجمّع اللفظي بموضعه في قائمة المشاكل، لا إشعار فشل عام", async () => {
    await openFile("ا.م");
    await waitProblems(0, 0, 15000);
    await hooks().explorer()!.reveal("ترميز/مكسور.م");
    const file = await waitFor("صف مكسور.م", () => q("file-ترميز/مكسور.م"));
    file.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const problem = await waitFor("تشخيص الترميز", () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')].find((r) => r.textContent!.includes("مكسور.م:1:1")), 15000);
    check(problem.textContent!.includes("UTF-8") && problem.textContent!.includes("0xff"), problem.textContent!);
    check(!q("notice"), `إشعار فشل عام: ${q("notice")?.textContent}`);
    check(headerText().includes("ا.م"), `تغيّر الملف المعروض: ${headerText()}`);
    (problem.querySelector(".problem-main") as HTMLElement).click();
    const details = await waitFor("تفاصيل التشخيص", () => q("problem-details"));
    check(details.textContent!.includes("UTF-8 من المحرر"), `التلميح: ${details.textContent}`);
    await shot("p2-not-utf8-open");
    await closeProblems();
    return problem.textContent!.slice(0, 90);
  }],

  // ------------------------------------------------------------ المجمّع 0.7.0

  ["0.7.0: أمثلة الأخطاء والتعداد والمخصصات بلا تشخيص، والتشغيل والبناء المستقل يطابقان الخرج المرجعي", async () => {
    const features = hooks().tables().info.features;
    if (!features.includes("enums") || !features.includes("error-handling") || !features.includes("allocators")) {
      return `تُخطّي: المجمّع لا يعلن enums وerror-handling وallocators (${features.length} ميزة)`;
    }
    const notes: string[] = [];
    // الخرج كله ظاهراً: اللوحة مكبَّرة، والوضع «نهائي» (بلا --debug-mem الذي يلحق تقرير الذاكرة بالخرج)
    const before = await invoke<Settings>("get_settings");
    await invoke("set_settings", { settings: { ...before, run_profile: "final" } });
    await showTerminal();
    if (q("terminal-panel")?.getAttribute("data-maximized") !== "true") q("term-maximize")?.click();
    try {
    for (const name of ["اخطاء_جرب_والا", "تعداد", "مخصصات"]) {
      const file = `ميزات070/${name}.م`;
      // آخر سطر في ملف الخرج المرجعي وصف لرمز الخروج (--- exit: 0 ---) لا خرج
      const expected = (await diskContent(`ميزات070/${name}.out`)).trimEnd().split("\n").filter((l) => !/^--- exit: \d+ ---$/.test(l));
      await openFile(file);
      await waitProblems(0, 0, 20000);
      // التشغيل بالزر: الخرج في الطرفية سطراً سطراً كالملف المرجعي
      await runAndWaitStart();
      check((await waitExit(60000)) === "ok", `${name}: رمز خروج التشغيل`);
      const ran = terminal();
      const missing = expected.filter((line) => !ran.includes(line));
      check(missing.length === 0, `${name}: أسطر غائبة عن التشغيل: ${JSON.stringify(missing.slice(0, 3))}`);
      if (name === "تعداد") await shot("q1-enum-run");
      // البناء المستقل (محسَّن افتراضياً) ثم تشغيل الناتج
      await click("build");
      const field = (await waitFor("نافذة البناء", () => q("build-output"))) as HTMLInputElement;
      const output = `ميزات070/${name}_مبني`;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, output);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(100);
      q("build-confirm")!.click();
      await waitFor(`بناء ${name}`, () => q("built")?.textContent?.includes(output), 120000);
      await showTerminal();
      await clearTerminal();
      q("run-built")!.click();
      await waitFor(`تشغيل ${name} المبني`, () => expected.every((line) => terminal().includes(line)), 30000);
      await waitFor("انتهاء التشغيل", () => statusKind() === "finished", 15000);
      if (name === "مخصصات") await shot("q2-allocators-built");
      notes.push(`${name}: ${expected.length} سطراً`);
    }
    } finally {
      if (q("terminal-panel")?.getAttribute("data-maximized") === "true") q("term-maximize")?.click();
      await invoke("set_settings", { settings: { ...(await invoke<Settings>("get_settings")), run_profile: before.run_profile } });
    }
    return notes.join("، ");
  }],

  ["0.7.0: أخطاء الترجمة الجديدة بموضعها وتلميحها (!ن يُستعمل كأنه ن، تعداد ناقص في حالات)", async () => {
    if (!hooks().tables().info.features.includes("error-handling")) return "تُخطّي: المجمّع لا يعلن error-handling";
    await openFile("ا.م");
    const original = editorText();
    // من «أخطاء محتملة» في الكتاب المرجعي (13-errors و12-enums)
    // قراءة العدد من النص: عدد(ن) حتى 0.11، وحلل(ن, عدد64) منذ 0.12
    const intName = commonTypes(hooks().tables()).int;
    const parse = hooks().tables().builtins.has("حلل") ? `حلل(ن, ${intName})` : `${intName}(ن)`;
    await setEditorText(`داله نصف(ن نص) !${intName}:\n    ارجع جرّب ${parse} / 2\nس = نصف("8")\n`);
    await waitProblems(1, 0, 15000);
    await waitFor("تشخيص !ن", () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
    const misuse = editorDiagnostics().find((d) => d.severity === "error")!;
    const line = hooks().view()!.state.doc.lineAt(misuse.from);
    check(line.number === 3 && misuse.from - line.from === 4 && misuse.message.includes("!عدد") && misuse.message.includes("والا"), `!ن: ${line.number}:${misuse.from - line.from + 1} ${misuse.message}`);
    await openProblems();
    const row = await waitFor("صف المشكلة", () => document.querySelector<HTMLElement>('[data-testid="problem"]'));
    check(row.textContent!.includes("ا.م:3:5"), row.textContent!);
    (row.querySelector(".problem-main") as HTMLElement).click();
    const details = await waitFor("تفاصيل", () => q("problem-details"));
    check(details.textContent!.includes("جرّب"), `التلميح: ${details.textContent}`);
    await shot("q3-error-handling-diagnostic");
    await setEditorText("تعداد اشارة:\n    احمر\n    اخضر\nا = اشارة.احمر\nحالات ا:\n    حاله اشارة.احمر:\n        اطبع(\"قف\")\n");
    await waitFor("تشخيص التعداد", () => editorDiagnostics().some((d) => d.severity === "error" && d.message.includes("اخضر")), 15000);
    const enumError = editorDiagnostics().find((d) => d.severity === "error")!;
    const enumLine = hooks().view()!.state.doc.lineAt(enumError.from).number;
    await shot("q4-enum-missing-case");
    await closeProblems();
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    return `!ن عند 3:5؛ التعداد الناقص في السطر ${enumLine}: ${enumError.message.slice(0, 60)}`;
  }],

  // ------------------------------------------------------------ المجمّع 0.8.0 (عقد الأدوات 2)

  ["0.8.0: معرّف الرسالة في قائمة المشاكل وفي تلميح المحرر، وزر ينسخه؛ ولا واجهة للمهجور", async () => {
    if (!hooks().tables().info.features.includes("message-ids")) return "تُخطّي: المجمّع لا يعلن message-ids";
    await openFile("ا.م");
    const original = editorText();
    await setEditorText("اطبع(غير_معرف)\n");
    await waitProblems(1, 0, 15000);
    await waitFor("تشخيص في المحرر", () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
    const mark = editorDiagnostics().find((d) => d.severity === "error")!;
    check(/^\[خطأ دلالي E\d{4}\] /.test(mark.message), `وسم التلميح: ${mark.message}`);
    await openProblems();
    const row = await waitFor("صف المشكلة", () => document.querySelector<HTMLElement>('[data-testid="problem"]'));
    const id = row.getAttribute("data-id") ?? "";
    check(/^E\d{4}$/.test(id) && row.querySelector('[data-testid="problem-id"]')?.textContent === id, `المعرّف في الصف: ${row.textContent}`);
    check(mark.message.includes(id), `معرّف الصف ${id} غير معرّف التلميح`);
    row.querySelector<HTMLElement>('[data-testid="problem-copy-id"]')!.click();
    await waitFor("علامة النسخ", () => row.querySelector('[data-testid="problem-copy-id"]')?.textContent === "✓", 3000);
    const copied = await readClipboard();
    check(copied === id, `الحافظة: ${JSON.stringify(copied)} والمعرّف ${id}`);
    // «شرح»: صفحة المعرّف في فهرس الأخطاء تُطلب من المتصفح الافتراضي (هنا ملف MCE_OPEN_LOG بدل المتصفح)
    const opened = () => invoke<{ content: string }>("read_file", { name: ".open-log" }).then((f) => f.content, () => "");
    const before = await opened();
    row.querySelector<HTMLElement>('[data-testid="problem-help"]')!.click();
    const want = `url https://meemlang.org/docs/errors/catalog/#${id}`;
    let got = "";
    for (let i = 0; i < 30 && !(got = await opened()).trim().endsWith(want); i++) await sleep(100);
    check(got.trim().endsWith(want), `ما طُلب فتحه: ${JSON.stringify(got.slice(before.length))}`);
    // وغير meemlang.org يُرفض في Rust ولا يُفتح
    for (const bad of ["https://evil.example/", "http://meemlang.org/", "https://meemlang.org.evil.example/", "file:///etc/passwd"]) {
      const err = await invoke("open_site_url", { url: bad }).then(() => "", (e) => String(e));
      check(err.includes("لا يفتح المحرر إلا روابط"), `${bad}: ${err || "فُتح"}`);
    }
    check((await opened()).trim().endsWith(want), `فُتح رابط مرفوض: ${await opened()}`);
    check(!document.querySelector('[data-testid="problems-deprecated"]') && !document.body.textContent!.includes("صيغة مهجورة"), "واجهة المهجور ما زالت");
    await shot("s1-message-id");
    await closeProblems();
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    return `${id} نُسخ إلى الحافظة، و«شرح» طلب ${want.slice(4)}`;
  }],

  // ------------------------------------------------------------ البحث والاستبدال والاختصارات

  ["اختصارات 1: Ctrl+F لوحة بحث بعبارات عربية، وEnter ينتقل بين المطابقات، وEscape يغلقها", async () => {
    await openFile("ا.م");
    shortcutOriginal = editorText();
    await setEditorText(SHORTCUT_SAMPLE);
    const view = hooks().view()!;
    // المؤشر بعد المطابقة الأولى: Enter ينتقل إلى الثانية ثم الثالثة، وShift+Enter يعود
    view.dispatch({ selection: { anchor: SHORTCUT_SAMPLE.indexOf("س") + 1 } });
    view.focus();
    await editorKey("f", { ctrlKey: true });
    const panel = await waitFor("لوحة البحث", () => document.querySelector<HTMLElement>(".cm-search"), 3000);
    const field = panel.querySelector<HTMLInputElement>("input[main-field]")!;
    check(document.activeElement === field, "المؤشر ليس في حقل البحث");
    check(field.placeholder === "بحث" && panel.querySelector<HTMLInputElement>("input[name=replace]")!.placeholder === "استبدال", "عبارات الحقول");
    for (const label of ["التالي", "السابق", "الكل", "استبدل الكل", "مطابقة الحالة", "تعبير نمطي", "كلمة كاملة"]) {
      check(panel.textContent!.includes(label), `«${label}» ليس في اللوحة: ${panel.textContent}`);
    }
    await shot("k1-search-panel");
    setSearchField(field, "س");
    const first = SHORTCUT_SAMPLE.indexOf("س");
    const second = SHORTCUT_SAMPLE.indexOf("س", first + 1);
    const third = SHORTCUT_SAMPLE.indexOf("س", second + 1);
    await fieldKey(field, "Enter");
    check(view.state.selection.main.from === second, `Enter: ${view.state.selection.main.from} لا ${second}`);
    await fieldKey(field, "Enter");
    check(view.state.selection.main.from === third, `Enter الثاني: ${view.state.selection.main.from} لا ${third}`);
    await fieldKey(field, "Enter", { shiftKey: true });
    check(view.state.selection.main.from === second, `Shift+Enter: ${view.state.selection.main.from} لا ${second}`);
    await fieldKey(field, "Escape");
    await waitFor("إغلاق لوحة البحث", () => !document.querySelector(".cm-search"), 3000);
    return `«س»: ${second} ثم ${third} ثم ${second}`;
  }],

  ["اختصارات 2: Ctrl+H يفتح البحث والمؤشر في حقل الاستبدال، و«استبدل الكل»، وCtrl+Z وCtrl+Y", async () => {
    const view = hooks().view()!;
    view.focus();
    await editorKey("h", { ctrlKey: true });
    const panel = await waitFor("لوحة البحث", () => document.querySelector<HTMLElement>(".cm-search"), 3000);
    const replace = panel.querySelector<HTMLInputElement>("input[name=replace]")!;
    check(document.activeElement === replace, `المؤشر في ${(document.activeElement as HTMLInputElement)?.name ?? document.activeElement?.tagName}`);
    setSearchField(panel.querySelector<HTMLInputElement>("input[main-field]")!, "س");
    setSearchField(replace, "قيمة");
    panel.querySelector<HTMLButtonElement>("button[name=replaceAll]")!.click();
    await sleep(100);
    const replaced = SHORTCUT_SAMPLE.split("س").join("قيمة");
    check(editorText() === replaced, `بعد «استبدل الكل»: ${editorText()}`);
    await fieldKey(replace, "Escape");
    await waitFor("إغلاق لوحة البحث", () => !document.querySelector(".cm-search"), 3000);
    view.focus();
    await editorKey("z", { ctrlKey: true });
    check(editorText() === SHORTCUT_SAMPLE, `Ctrl+Z: ${editorText()}`);
    await editorKey("y", { ctrlKey: true });
    check(editorText() === replaced, `Ctrl+Y: ${editorText()}`);
    await editorKey("z", { ctrlKey: true });
    check(editorText() === SHORTCUT_SAMPLE, "Ctrl+Z الثاني");
    return `${SHORTCUT_SAMPLE.split("س").length - 1} استبدالات في تعديل واحد`;
  }],

  ["اختصارات 3: Ctrl+/ وCtrl+S وCtrl+` وCtrl+W، وF1 نافذة الاختصارات بكل ما فيها", async () => {
    const view = hooks().view()!;
    // Ctrl+/ يعلّق السطر الأول ثم يعيده
    view.dispatch({ selection: { anchor: 0 } });
    view.focus();
    const line1 = () => view.state.doc.line(1).text;
    const before = line1();
    await editorKey("/", { ctrlKey: true });
    check(line1() !== before && line1().includes(before), `بعد Ctrl+/: ${line1()}`);
    await editorKey("/", { ctrlKey: true });
    check(line1() === before, `بعد Ctrl+/ الثاني: ${line1()}`);
    // Ctrl+S: المحتوى الأصلي يعود ويُحفظ
    await setEditorText(shortcutOriginal);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && (await diskContent("ا.م")) !== shortcutOriginal; i++) await sleep(100);
    check((await diskContent("ا.م")) === shortcutOriginal, "Ctrl+S لم يحفظ");
    await waitFor("لا تعديل غير محفوظ", () => (q("save") as HTMLButtonElement | null)?.disabled, 3000);
    // Ctrl+`: الطرفية تُخفى ثم تُظهر
    const hidden = () => q("terminal-panel")?.hidden ?? true;
    const was = hidden();
    const backquote = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true, bubbles: true, cancelable: true }));
    backquote();
    await waitFor("تبديل الطرفية", () => hidden() !== was, 3000);
    backquote();
    await waitFor("إعادة الطرفية", () => hidden() === was, 3000);
    // Ctrl+W يغلق التبويب (محفوظ: بلا سؤال)
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("إغلاق التبويب", () => !q("tab-ا.م"), 3000);
    check(!q("close-tab-modal"), "سؤال عند إغلاق ملف محفوظ");
    // F1
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", code: "F1", bubbles: true, cancelable: true }));
    const modal = await waitFor("نافذة الاختصارات", () => q("shortcuts-modal"), 3000);
    const rows = modal.querySelectorAll('[data-testid="shortcut"]').length;
    const total = SHORTCUTS.reduce((n, g) => n + g.items.length, 0);
    check(rows === total, `صفوف ${rows} من ${total}`);
    for (const k of ["Ctrl+F", "Ctrl+H", "Ctrl+S", "Ctrl+W", "Ctrl+`", "Ctrl+/", "F1"]) check(modal.textContent!.includes(k), `${k} ليس في النافذة`);
    await shot("k3-shortcuts");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق نافذة الاختصارات", () => !q("shortcuts-modal"), 3000);
    q("shortcuts")!.click();
    await waitFor("الزر يفتح النافذة", () => q("shortcuts-modal"), 3000);
    q("shortcuts-close")!.click();
    await waitFor("إغلاق", () => !q("shortcuts-modal"), 3000);
    return `${total} اختصاراً في النافذة`;
  }],

  ["الانتقال إلى التعريف: F12 على استدعاء يحدّد اسم الدالة في سطرها، وCtrl+نقر على متغير محلي يصل إلى أول إسناد له في دالته", async () => {
    await openFile("ا.م");
    const original = editorText();
    const int = commonTypes(hooks().tables()).int ?? "عدد";
    const program = [
      `داله ضعف(س ${int}) ${int}:`,
      "    ناتج = س * 2",
      "    ارجع ناتج",
      "ناتج = 5",
      ...Array.from({ length: 60 }, (_, i) => `# سطر حشو ${i + 1} حتى يلزم التمرير`),
      "اطبع(ضعف(ناتج))",
      "",
    ].join("\n");
    await setEditorText(program);
    const view = hooks().view()!;
    const selected = () => {
      const { from, to } = view.state.selection.main;
      return [view.state.doc.lineAt(from).number, view.state.sliceDoc(from, to)];
    };
    // F12 على «ضعف» في آخر سطر: يحدّد «ضعف» في السطر 1 ويمرّر إليه
    view.dispatch({ selection: { anchor: program.lastIndexOf("ضعف") + 1 } });
    view.focus();
    await editorKey("F12");
    check(JSON.stringify(selected()) === JSON.stringify([1, "ضعف"]), `F12: ${JSON.stringify(selected())}`);
    await sleep(150);
    check(view.visibleRanges[0].from === 0, `السطر 1 ليس ظاهراً: ${view.visibleRanges[0].from}`);
    // F12 على «ناتج» في آخر سطر: متغير الملف (السطر 4)، لا المحلي في ضعف
    view.dispatch({ selection: { anchor: program.lastIndexOf("ناتج") + 1 } });
    await editorKey("F12");
    check(JSON.stringify(selected()) === JSON.stringify([4, "ناتج"]), `F12 على ناتج: ${JSON.stringify(selected())}`);
    // Ctrl+نقر على «ناتج» في «ارجع ناتج»: المحلي (السطر 2)
    const at = program.indexOf("ناتج", program.indexOf("ارجع")) + 2;
    view.dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    await sleep(150);
    const box = view.coordsAtPos(at)!;
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", {
      clientX: (box.left + box.right) / 2, clientY: (box.top + box.bottom) / 2, button: 0, ctrlKey: true, bubbles: true, cancelable: true,
    }));
    await sleep(120);
    check(JSON.stringify(selected()) === JSON.stringify([2, "ناتج"]), `Ctrl+نقر: ${JSON.stringify(selected())}`);
    check(view.state.selection.ranges.length === 1, `مؤشرات: ${view.state.selection.ranges.length}`);
    await shot("def-ctrl-click");
    // اسم في تعليق: F12 لا يحرّك المؤشر
    const inComment = program.indexOf("حشو") + 1;
    view.dispatch({ selection: { anchor: inComment } });
    await editorKey("F12");
    check(view.state.selection.main.head === inComment && view.state.selection.main.empty, "F12 في تعليق حرّك المؤشر");
    // المحتوى الأصلي يعود ويُحفظ، ويُغلق التبويب كما كان
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && (await diskContent("ا.م")) !== original; i++) await sleep(100);
    check((await diskContent("ا.م")) === original, "Ctrl+S لم يحفظ الأصل");
    await waitFor("لا تعديل غير محفوظ", () => (q("save") as HTMLButtonElement | null)?.disabled, 3000);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("إغلاق التبويب", () => !q("tab-ا.م"), 3000);
    return "F12 ← السطر 1 ثم 4، وCtrl+نقر ← 2، ولا انتقال من تعليق";
  }],

  // ------------------------------------------------------------ ميم 0.10.0: أخطاء التشغيل، والتشغيل السريع، وفتح الملفات

  ["0.10.0: خطأ التشغيل E0429 في قائمة المشاكل بموضعي الإنشاء والتحرير ظاهرين في الصف، ويفتح كلٌّ سطره", async () => {
    const supported = (await invoke<{ options: { flag: string }[] }>("compiler_options")).options.map((o) => o.flag);
    if (!supported.includes("--release")) return "تُخطّي: المجمّع بلا --release (قبل 0.10.0)";
    await newFile("كاشف/بعد_التحرير.م");
    await setEditorText(USE_AFTER_FREE);
    // --check لا يبلّغه (لا تنفيذ في الفحص): القائمة فارغة قبل التشغيل
    await waitProblems(0, 0, 15000);
    await runAndWaitStart();
    const kind = await waitExit();
    check(/\[خطأ تشغيل E0429\]/.test(terminal()), `الطرفية: ${terminal().slice(-300)}`);
    const row = await waitFor("صف E0429", () => document.querySelector<HTMLElement>('[data-testid="problem"][data-id="E0429"]'), 8000);
    const places = [...row.querySelectorAll<HTMLElement>('[data-testid="problem-runtime-related"] .problem-place')];
    check(places.length === 2, `المواضع في الصف: ${places.length}`);
    check(places[0].textContent!.replace(/\s+/g, " ").includes("أُنشئت في سطر 2"), places[0].textContent!);
    check(places[1].textContent!.replace(/\s+/g, " ").includes("حُرّرت في سطر 4"), places[1].textContent!);
    check(row.querySelector('[data-testid="problem-id"]')?.textContent === "E0429", "المعرّف");
    // عدّاد شريط الحالة يحسب خطأ التشغيل كما تعرضه القائمة (لا «✓ لا أخطاء» والقائمة فيها خطأ)
    await waitFor("العدّاد يحسب خطأ التشغيل", () => problemsCount()?.[0] === 1, 3000).catch(() => {
      throw new Error(`العدّاد: ${problemsCount()} «${q("problems")?.textContent}»`);
    });
    check(!q("problems")!.textContent!.includes("لا أخطاء"), `العدّاد: ${q("problems")!.textContent}`);
    await shot("r1-runtime-e0429-problems");
    places[1].click();
    await waitFor("الانتقال إلى سطر التحرير", () => cursorLineCol()[0] === 4, 3000);
    places[0].click();
    await waitFor("الانتقال إلى سطر الإنشاء", () => cursorLineCol()[0] === 2, 3000);
    // والسطران معلَّمان في المحرر نفسه (علامة على السطر كله)
    const marked = editorDiagnostics().filter((d) => d.severity === "info").map((d) => hooks().view()!.state.doc.lineAt(d.from).number);
    check(marked.includes(2) && marked.includes(4), `العلامات في المحرر: ${marked}`);
    return `رمز الخروج: ${kind}`;
  }],

  ["0.10.0: «تشغيل سريع (--release)» ظاهر بجانب التشغيل: يمرّر --release، والافتراضي يشغّل بالكاشف", async () => {
    const toggle = q("fast-run-toggle") as HTMLInputElement | null;
    const supported = (await invoke<{ options: { flag: string }[] }>("compiler_options")).options.map((o) => o.flag);
    if (!supported.includes("--release")) { check(!toggle, "الخيار ظاهر مع مجمّع بلا --release"); return "تُخطّي: المجمّع بلا --release"; }
    check(toggle && !toggle.checked, "الخيار غير ظاهر، أو مفعّل افتراضياً");
    toggle!.click();
    await waitFor("حفظ الخيار", () => hooks().settings()?.run_flags?.["--release"] === true, 3000);
    await runAndWaitStart();
    await waitExit();
    const screen = terminal();
    check(/ --release/.test(screen), `الأمر بلا --release: ${screen.slice(0, 200)}`);
    check(!/E0429/.test(screen), "الكاشف ما زال يعمل مع --release");
    await sleep(500);
    check(!document.querySelector('[data-testid="problem"][data-id="E0429"]'), "خطأ التشغيل القديم بقي في القائمة");
    await shot("r2-fast-run");
    (q("fast-run-toggle") as HTMLInputElement).click();
    await waitFor("إلغاء الخيار", () => hooks().settings()?.run_flags?.["--release"] === false, 3000);
    await setEditorText("اطبع(1)\n");
    await click("save");
    // تعديل الملف يسقط أخطاء التشغيل القديمة: العدّاد يعود إلى الفحص وحده
    await waitProblems(0, 0, 15000);
    return "--release في الأمر، ولا E0429";
  }],

  ["فتح الملفات: تشغيل ثانٍ للمحرر بملف يفتحه في النافذة نفسها (مثيل واحد)، وملف ليس .م يُرفض بتنبيه", async () => {
    const project = hooks().settings()!.project_dir!;
    await invoke("save_file", { name: "مفتوح/من الخارج.م", content: "اطبع(\"فُتح\")\n", expectedStamp: null, force: false });
    const code = await invoke<number | null>("e2e_launch_second", { paths: [`${project}/مفتوح/من الخارج.م`] });
    check(code === 0, `رمز خروج التشغيل الثاني: ${code}`);
    await waitFor("فتح الملف في النافذة نفسها", () => headerText().includes("من الخارج.م") && editorText().includes("فُتح"), 8000);
    check(q("tab-مفتوح/من الخارج.م"), "لا تبويب للملف");
    // وملف ليس .م يُرفض بتنبيه، والمحرر يبقى على ملفه
    const second = await invoke<number | null>("e2e_launch_second", { paths: [`${project}/ملاحظات.txt`] });
    check(second === 0, `رمز خروج التشغيل الثاني: ${second}`);
    await waitFor("تنبيه «ليس ملف ميم»", () => q("notice")?.textContent?.includes("ليس ملف ميم"), 8000);
    (q("notice")!.querySelector(".terminal-close") as HTMLButtonElement | null)?.click();
    return "التشغيلان الثانيان خرجا بـ 0، والملف فُتح في النافذة نفسها";
  }],

  ["خط Cairo مضمَّن: يُحمَّل من ملف محلي، ولا طلب إلى الشبكة، ورخصته OFL في «حول» وذكره في الإعدادات", async () => {
    await document.fonts.ready;
    const cairo = [...document.fonts].filter((f) => f.family.replace(/['"]/g, "") === "Cairo");
    check(cairo.length > 0 && cairo.every((f) => f.status === "loaded"), `خط Cairo: ${cairo.map((f) => f.status).join("،") || "غائب"}`);
    check(document.fonts.check("16px Cairo", "ميم"), "Cairo لا يرسم الحروف العربية");
    const resources = performance.getEntriesByType("resource").map((r) => r.name);
    const external = resources.filter((u) => !/^(https?:\/\/(localhost|127\.0\.0\.1|tauri\.localhost)|tauri:|ipc:|asset:|data:|blob:)/.test(u));
    check(external.length === 0, `طلبات خارجية: ${external.join("، ")}`);
    const font = resources.find((u) => /Cairo-Variable[^/]*\.ttf/.test(u));
    check(Boolean(font), `ملف الخط ليس بين الموارد: ${resources.filter((u) => /\.(ttf|woff2?)/.test(u)).join("، ") || "لا خطوط"}`);
    // «حول»: المكوّن ونص رخصته
    await click("about");
    const item = await waitFor("Cairo في رخص المكوّنات", () => q("component-Cairo (خط)"), 8000);
    check(item.textContent!.includes("OFL-1.1"), item.textContent!);
    item.click();
    const text = await waitFor("نص الرخصة", () => q("about-component-license")?.textContent, 3000);
    check(text.includes("SIL Open Font License") && text.includes("Cairo Project Authors"), text.slice(0, 200));
    await shot("f1-about-cairo-license");
    // ورخصة ميم بنصها العربي من الحزمة المضمَّنة (LICENSE)، منذ 0.9.1
    const meemLicense = q("about-meem-license")?.textContent ?? "";
    const bundled = (await invoke<{ license: string | null }>("about_info")).license;
    if (bundled) check(meemLicense === bundled && meemLicense.startsWith("رخصة ميم"), `نص رخصة ميم في «حول»: ${meemLicense.slice(0, 80)}`);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق «حول»", () => !q("about-modal"), 3000);
    await click("settings");
    const hint = await waitFor("ذكر الخط في الإعدادات", () => q("settings-ui-font"), 3000);
    check(hint.textContent!.includes("Cairo") && hint.textContent!.includes("Open Font License"), hint.textContent!);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق الإعدادات", () => !q("settings-modal"), 3000);
    return `${font!.replace(/^.*\//, "")}، ${resources.length} مورداً كلها محلية`;
  }],

  ["مدخل ليس UTF-8 (0.6.0): نصف زوج بديل في المحرر لا يُسقط المحرر، والفحص يعمل بعده", async () => {
    await openFile("ا.م");
    const original = editorText();
    // سلسلة JavaScript فيها نصف زوج بديل وحيد: لا تُرمَّز UTF-8 سليماً (أقرب ما يصل من المحرر إلى مدخل ليس UTF-8)
    await setEditorText('اطبع("\uD800")\n');
    await sleep(2500);
    check(hooks().view() && editorText().includes("\uD800"), "المحرر سقط أو غيّر النص");
    check(!q("notice") || !/panic|ذعر/i.test(q("notice")!.textContent!), `إشعار: ${q("notice")?.textContent}`);
    // الفحص ما زال يعمل: خطأ عادي يظهر بموضعه
    await setEditorText("اطبع(غير_معرف)\n");
    await waitProblems(1, 0, 15000);
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
  }],

  ["تخطيط عربي حقيقي (setxkbmap ara على الخادم الافتراضي): الحرف لا يتكرر في المحرر ولا في الطرفية", async () => {
    // المفاتيح الفيزيائية s g h l ثم مسافة ثم l v p f h: بالتخطيط العربي «سلام مرحبا»
    const typed = "sghl lvpfh";
    const expected = "سلام مرحبا";
    await openFile("ا.م");
    const original = editorText();
    try {
      await report("XKBMAP ara");
      await sleep(1500);
      await setEditorText("");
      const view = hooks().view()!;
      view.focus();
      await sleep(300);
      await report(`XCODES ${typed}`);
      await waitFor("الكتابة في المحرر", () => editorText().length >= expected.length, 10000);
      await sleep(800);
      check(editorText() === expected, `المحرر: ${JSON.stringify(editorText())}`);
      await shot("p3-arabic-layout-editor");
      await showTerminal();
      await termSend("\x05\x15");
      await sleep(300);
      q("terminal-input")!.focus();
      await report(`XCODES ${typed}`);
      await waitFor("الكتابة في الطرفية", () => termCursorLine().includes("مرحبا"), 10000);
      await sleep(800);
      const line = termCursorLine().trimEnd();
      check(line.endsWith(expected) && line.split(expected).length === 2, `الطرفية: ${JSON.stringify(line)}`);
      await shot("p4-arabic-layout-terminal");
      await termSend("\x05\x15");
      return `المحرر ${JSON.stringify(editorText())}، الطرفية ${JSON.stringify(line.slice(-expected.length - 2))}`;
    } finally {
      await report("XKBMAP us");
      await sleep(800);
      await setEditorText(original);
    }
  }],
];

const tests: Test[] = [
  ["شجرة الملفات: المجلدات أولاً ثم الملفات، وشارة ملف الإدخال", async () => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="file-tree"] .tree-row')];
    const kinds = rows.map((r) => r.getAttribute("data-testid")!.split("-")[0]);
    check(rows.length >= 8 && kinds.includes("dir") && kinds.includes("file"), `صفوف الشجرة: ${kinds}`);
    check(kinds.lastIndexOf("dir") < kinds.indexOf("file"), `المجلدات ليست أولاً: ${kinds}`);
    check(q("dir-متعدد") && q("file-ا.م"), "عناصر الجذر ناقصة");
    check(q("file-اختبار_الخطوة2.م")!.textContent!.includes("⌨"), "لا شارة لملف الإدخال");
    return rows.map((r) => r.getAttribute("data-testid")!.replace(/^(dir|file)-/, "")).join(" | ");
  }],

  ...bundleTests,

  ...languageTests,

  ["اسم الملف الجديد (في الشجرة): رفض المسارات و.. و- والرموز، ومنع الاسم الموجود", async () => {
    q("file-tree")!.click();
    await click("new-file");
    const input = await waitFor("حقل التسمية", () => q("tree-input") as HTMLInputElement | null);
    check(input.value === ".م", `القيمة الابتدائية: ${input.value}`);
    for (const bad of ["../x.م", "/س.م", "مجلد/س.م", "-س.م", "س:ص.م", "س*.م", "..", " س.م", "س.م.", "تحذير.م"]) {
      await typeInto("tree-input", bad);
      check(q("tree-input-error"), `قُبل الاسم ${bad}`);
      q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await sleep(60);
      check(q("tree-input"), `Enter أنشأ ${bad}`);
    }
    check(q("tree-input-error")!.textContent!.includes("يوجد عنصر"), "لا رسالة عن الاسم الموجود");
    q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor("إلغاء الإنشاء", () => !q("tree-input") && !q("tree-draft"));
    await openFile("ا.م");
    for (const [command, args] of [
      ["tree_create", { path: "../خارج.م", dir: false }], ["tree_create", { path: "-س.م", dir: false }],
      ["tree_create", { path: "ا.م", dir: false }], ["tree_rename", { from: "ا.م", to: "../ا.م" }],
      ["tree_rename", { from: "ا.م", to: "ب.م" }], ["tree_copy", { from: "ا.م", toDir: ".." }],
      ["tree_delete", { paths: ["../proj"] }], ["tree_delete", { paths: [""] }], ["tree_list", { dir: "..", hidden: true }],
      ["read_file", { name: "../cfg/settings.json" }],
    ] as [string, Record<string, unknown>][]) {
      const refused = await invoke(command, args).then(() => false, () => true);
      check(refused, `الخلفية قبلت ${command} ${JSON.stringify(args)}`);
    }
    for (const bad of ["../x.م", "-س.م", "/tmp/س.م", "ا/../../ب.م"]) {
      const refused = await invoke("save_file", { name: bad, content: "x", expectedStamp: null, force: true })
        .then(() => false, () => true);
      check(refused, `الخلفية قبلت الاسم ${bad}`);
    }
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
    await waitFor("بدء التشغيل بعد الاستبدال", () => statusKind() === "running" || terminal().includes("من المحرر 2"));
    check((await waitExit()) === "ok", "لم ينجح التشغيل بعد الاستبدال");
    check(terminal().includes("من المحرر 2"), "لم يُشغَّل محتوى المحرر");
    check((await diskContent("خارجي.م")).includes("من المحرر 2"), "لم يُكتب محتوى المحرر بعد الموافقة");

    // تعديل خارجي والملف بلا تعديلات في المحرر: المراقبة تعيد تحميله وحدها، فلا يُشغَّل غير المعروض
    await waitExternalEdit("خارجي.م", "تعديل خارجي 3");
    await waitFor("إعادة التحميل التلقائية", () => editorText().includes("تعديل خارجي 3"), 5000);
    check(!headerText().includes("غير محفوظ") && !q("conflict-modal"), "الملف النظيف لم يُحمَّل بهدوء");
    await click("run");
    await waitFor("بدء تشغيل النسخة المحمَّلة", () => statusKind() === "running" || terminal().includes("تعديل خارجي 3"));
    check((await waitExit()) === "ok" && terminal().includes("تعديل خارجي 3") && !q("conflict-modal"), "تشغيل النسخة المحمَّلة");
  }],

  ["إصلاح الصيغة القديمة: تعديل واحد في المحرر، القرص لا يُمسّ، و Ctrl+Z يتراجع", async () => {
    await openFile("قديم.م");
    const before = editorText();
    const disk = await diskContent("قديم.م");
    // الصيغ القديمة: أخطاء منذ 0.8.0 (تلميحها يذكر --fix)، وتحذيرات قبله
    await waitFor("تشخيصات الصيغة القديمة", () => ((problemsCount()?.[0] ?? 0) + (problemsCount()?.[1] ?? 0)) > 0, 8000);
    await waitFor("إبراز زر الإصلاح", () => q("fix")!.className.includes("btn-fix"), 5000);
    await sleep(800);          // كي لا تُدمج خطوة الإصلاح مع ما قبلها في سجل التراجع
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    const fixed = editorText();
    await waitFor("علامة «غير محفوظ» بعد الإصلاح", () => headerText().includes("غير محفوظ"), 3000);
    check((await diskContent("قديم.م")) === disk, "الإصلاح كتب على الملف");
    const names = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(names.filter((n) => n.startsWith("قديم")).join() === "قديم.م", `ملفات جديدة في المشروع: ${names}`);
    await waitProblems(0, 0, 8000);
    check(infoText().includes("إصلاح الصيغة القديمة") && infoText().includes("Ctrl+Z"), "تقرير الإصلاح غير معروض");
    await shot("fix");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === before, "تراجع واحد لم يُعد النص كله");
    await waitFor("زوال «غير محفوظ» بعد التراجع", () => !headerText().includes("غير محفوظ"), 3000);
    // ملف بلا صيغ قديمة: لا تغيير، والتقرير يقول ذلك
    await openFile("ب.م");
    const clean = editorText();
    await click("fix");
    await waitFor("تقرير بلا إصلاح", () => infoText().includes("لم يتغير شيء"), 10000);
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
    // سياقية (حتى 0.10): مفتاحية قبل التعريف واسم في غيره؛ ومنذ 0.11 محجوزة: مفتاحية حيث وردت
    const privateContextual = hooks().tables().keywords.get("خاص")?.contextual;
    check(kindsOf("خاص") === (privateContextual ? "langKeyword,langVariable" : "langKeyword"), `خاص: ${kindsOf("خاص")}`);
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
      const problems = buildProblems(main, result.diagnostics, import.meta.env.VITE_E2E_PROJECT as string);
      for (const p of problems) {
        // (ملف خارج المشروع — وحدة قياسية — يُعرض باسمه ولا يُفتح: label يبدأ بـ <stdlib>/)
        const external = (label: string) => label.startsWith("<");
        check((p.file && files.includes(p.file)) || external(p.label), `${main}: تشخيص في ملف ليس في المشروع: ${p.label}`);
        for (const r of p.related) check((r.file && files.includes(r.file)) || external(r.label), `${main}: موضع مرتبط في ملف ليس في المشروع: ${r.label}`);
      }
      // السكربت الخارجي يقارن هذه الأعداد بما يعطيه المجمّع مباشرة على الملفات الأصلية
      await report(`MULTI ${main.slice("متعدد/".length)} ${result.summary.errors} ${result.summary.warnings} ${[...new Set(problems.map((p) => p.file).filter(Boolean))].sort().join(",")}`);
    }
    return `${mains.length} ملف قبول`;
  }],

  ["متعدد: خطأ داخل مكتبة يظهر عند الاستدعاء، وقائمة المشاكل تفتح سطر المكتبة", async () => {
    await openFile("متعدد/14_خطأ_في_مكتبة.م");
    await waitProblems(2, 0, 8000);
    let diags = await waitFor("علامات الملف الرئيسي", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    check(diags.map((d) => d.text).join() === "اول_زائد_واحد,عميقة" && diags.every((d) => d.severity === "error"), JSON.stringify(diags));
    check(diags.every((d) => d.message.includes("في عامة.م، سطر 3")), "ملاحظة سطر المكتبة غير معروضة مع الخطأ");
    await openProblems();
    const rows = await waitFor("قائمة المشاكل", () => {
      const r = [...document.querySelectorAll('[data-testid="problem"]')];
      return r.length === 2 ? r : null;
    });
    check(rows.every((r) => r.getAttribute("data-file") === "متعدد/14_خطأ_في_مكتبة.م" && r.textContent!.includes("14_خطأ_في_مكتبة.م")), "اسم الملف غير معروض في قائمة المشاكل");
    // الصف سطر واحد؛ المواضع المرتبطة في تفاصيله التي تظهر عند النقر
    check(!q("problem-details") && document.querySelectorAll('[data-testid="problem-related"]').length === 0, "التفاصيل ظاهرة قبل النقر");
    (rows[0].querySelector(".problem-main") as HTMLElement).click();
    await waitFor("تفاصيل المشكلة", () => q("problem-details"));
    const related = [...document.querySelectorAll<HTMLElement>('[data-testid="problem-related"]')];
    check(related.length === 1 && related.every((r) => r.getAttribute("data-file") === "متعدد/عامة.م" && r.getAttribute("data-line") === "3"), "الموضع المرتبط في المكتبة غير معروض");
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
    await closeProblems();
    await waitFor("إخفاء القائمة", () => !q("problems-panel"));
  }],

  ["متعدد: استيراد ملف مفتوح معدّل غير محفوظ يُرى في الفحص، والقرص لا يُمسّ", async () => {
    await openFile("متعدد/مكتبه.م");
    const library = editorText();
    const libraryDisk = await diskContent("متعدد/مكتبه.م");
    const intType = commonTypes(hooks().tables()).int;
    await setEditorText(library + `\nداله لم_تُحفظ_بعد(س ${intType}) ${intType}:\n    ارجع س * 2\n`);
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
    // من --list-modules: القياسية، وما بجوار الملف، ومكتبات/ المشروع
    for (const name of ["رياضيات", "مكتبه", "اسرار", "مشتركة"]) check(labels.includes(name), `ناقص بعد استورد: ${name} (${labels})`);
    check(!labels.includes("اطبع") && !labels.includes("داله"), `غير الوحدات بعد استورد: ${labels}`);
    await setEditorText(main);
  }],

  ["متعدد: F12 على «اسرار.علنية» وعلى «علنية» غير المؤهَّلة يفتح ملف الوحدة ويحدّد الدالة، والمكتبة القياسية تُفتح للقراءة فقط", async () => {
    await openFile("متعدد/1_رئيسي.م");
    const main = editorText();
    const program = "استورد اسرار\nاستورد رياضيات\nس = اسرار.علنية(2)\nص = علنية(3) + حد_علني\nاطبع(س + ص, رياضيات.جذر(4.0))\n";
    await setEditorText(program);
    const selected = () => {
      const view = hooks().view()!;
      const { from, to } = view.state.selection.main;
      return JSON.stringify([view.state.doc.lineAt(from).number, view.state.sliceDoc(from, to)]);
    };
    const f12At = async (pos: number) => {
      const view = hooks().view()!;
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
      await editorKey("F12");
    };
    const results: string[] = [];
    for (const [what, pos, want] of [
      ["اسرار.علنية", program.indexOf("علنية") + 1, [7, "علنية"]],
      ["علنية", program.indexOf("علنية", program.indexOf("ص =")) + 1, [7, "علنية"]],
      ["حد_علني", program.indexOf("حد_علني") + 1, [1, "حد_علني"]],
    ] as const) {
      await openFile("متعدد/1_رئيسي.م");
      check(editorText() === program, "تعديل الملف الرئيسي غير المحفوظ ضاع بتبديل التبويب");
      await f12At(pos);
      await waitFor(`فتح اسرار.م من ${what}`, () => headerText().includes("متعدد/اسرار.م") && hooks().view()?.state.doc.toString().includes("داله علنية"), 10000);
      await waitFor(`تحديد ${want[1]}`, () => selected() === JSON.stringify(want), 3000).catch(() => {
        throw new Error(`${what}: التحديد ${selected()} لا ${JSON.stringify(want)}`);
      });
      results.push(`${what} ← ${want[0]}`);
    }
    await shot("def-module");
    // رياضيات.جذر في المكتبة القياسية: تبويب للقراءة فقط بشارته، والدالة محدَّدة، ولا تعديل ولا حفظ ولا إعادة تسمية
    await openFile("متعدد/1_رئيسي.م");
    await f12At(program.indexOf("جذر") + 1);
    const tab = "<stdlib>/رياضيات.م";
    await waitFor("تبويب المكتبة القياسية", () => q(`tab-${tab}`)?.classList.contains("active") && q("readonly-badge"), 10000);
    check(Boolean(q(`tab-readonly-${tab}`)), "لا شارة «للقراءة فقط» في التبويب");
    check(q("readonly-bar")!.textContent!.includes("رياضيات.م"), `الشريط: ${q("readonly-bar")!.textContent}`);
    await waitFor("تحديد جذر", () => JSON.parse(selected())[1] === "جذر", 3000).catch(() => {
      throw new Error(`التحديد في رياضيات.م: ${selected()}`);
    });
    const view = hooks().view()!;
    const stdlibText = view.state.doc.toString();
    check(view.state.readOnly, "المحرر ليس للقراءة فقط");
    check(stdlibText.includes("داله جذر"), "محتوى رياضيات.م");
    for (const [key, mods] of [["Delete", {}], ["Backspace", {}], ["/", { ctrlKey: true }]] as const) await editorKey(key, mods);
    check(view.state.doc.toString() === stdlibText, "تغيّر نص المكتبة القياسية");
    check((q("save") as HTMLButtonElement).disabled, "زر الحفظ مفعَّل");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("تنبيه «للقراءة فقط»", () => q("notice")?.textContent?.includes("للقراءة فقط"), 3000);
    (q("notice")!.querySelector(".terminal-close") as HTMLButtonElement | null)?.click();
    await editorKey("F2");
    const renamePanel = await waitFor("لوحة F2", () => document.querySelector<HTMLElement>('[data-testid="rename-panel"]'), 3000);
    check(!renamePanel.querySelector("input") && /للقراءة فقط/.test(renamePanel.textContent ?? ""), `لوحة F2: ${renamePanel.textContent}`);
    (renamePanel.querySelector("button[name=close]") as HTMLButtonElement).click();
    check(!(await invoke<{ name: string }[]>("list_files")).some((f) => f.name.includes("رياضيات")), "ملف المكتبة صار في المشروع");
    await shot("stdlib-readonly");
    results.push("رياضيات.جذر ← تبويب للقراءة فقط");
    await click(`tab-close-${tab}`);
    await waitFor("إغلاق تبويب المكتبة", () => !q(`tab-${tab}`), 3000);
    await openFile("متعدد/1_رئيسي.م");
    await setEditorText(main);
    return results.join("، ");
  }],

  ["F2: إعادة تسمية متغير في الملف كله بتراجع واحد، والنص والتعليق كما هما، والاسم المستعمل يُرفض في اللوحة، والحقل من وسيطه المسمّى", async () => {
    await openFile("ا.م");
    const original = editorText();
    const program = 'س = 1\nص = س + 2\nاطبع("س", س, ص)  # س\n';
    await setEditorText(program);
    const view = hooks().view()!;
    const panel = () => document.querySelector<HTMLElement>('[data-testid="rename-panel"]');
    const startAt = async (pos: number) => {
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
      await editorKey("F2");
      return waitFor("لوحة إعادة التسمية", () => panel(), 3000);
    };
    let dom = await startAt(0);
    let input = dom.querySelector<HTMLInputElement>("input[name=rename]")!;
    check(document.activeElement === input && input.value === "س", `الحقل: ${input.value}، التركيز على ${document.activeElement?.tagName}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "قيمة");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor("إغلاق اللوحة بعد التسمية", () => !panel(), 3000);
    const renamed = 'قيمة = 1\nص = قيمة + 2\nاطبع("س", قيمة, ص)  # س\n';
    check(editorText() === renamed, `بعد F2: ${JSON.stringify(editorText())}`);
    await shot("rename-done");
    await editorKey("z", { ctrlKey: true });
    check(editorText() === program, `تراجع واحد: ${JSON.stringify(editorText())}`);
    // اسم مستعمل: سبب الرفض في اللوحة، والنص كما هو، وEscape يغلقها
    dom = await startAt(0);
    input = dom.querySelector<HTMLInputElement>("input[name=rename]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "ص");
    (dom.querySelector("button[name=apply]") as HTMLButtonElement).click();
    await waitFor("سبب الرفض", () => dom.querySelector('[data-testid="rename-message"]')?.textContent?.includes("مستعمل"), 3000);
    check(editorText() === program, "تغيّر النص مع اسم مستعمل");
    await shot("rename-refused");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor("Escape يغلق اللوحة", () => !panel(), 3000);
    // دالة مدمجة: لا رمز يُعاد تسميته
    dom = await startAt(program.indexOf("اطبع") + 1);
    check(!dom.querySelector("input") && /لا رمز/.test(dom.textContent ?? ""), `لوحة اطبع: ${dom.textContent}`);
    (dom.querySelector("button[name=close]") as HTMLButtonElement).click();
    await waitFor("إغلاق", () => !panel(), 3000);
    // حقل: من الوسيط المسمّى، فيتغير في جسم الهيكل وبعد النقطة، لا المتغير بالاسم نفسه ولا النص
    const int = commonTypes(hooks().tables()).int ?? "عدد";
    const fields = `هيكل نقطة:\n    س ${int}\n    ص ${int}\nا = نقطة(س=1, ص=2)\nس = 5\nاطبع(ا.س, س, "ا.س")\n`;
    await setEditorText(fields);
    dom = await startAt(fields.indexOf("س=1") + 1);
    input = dom.querySelector<HTMLInputElement>("input[name=rename]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "سين");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor("إغلاق اللوحة بعد تسمية الحقل", () => !panel(), 3000);
    const fieldsRenamed = `هيكل نقطة:\n    سين ${int}\n    ص ${int}\nا = نقطة(سين=1, ص=2)\nس = 5\nاطبع(ا.سين, س, "ا.س")\n`;
    check(editorText() === fieldsRenamed, `بعد F2 على الحقل: ${JSON.stringify(editorText())}`);
    await shot("rename-field");
    // المحتوى الأصلي يعود ويُحفظ، ويُغلق التبويب
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && (await diskContent("ا.م")) !== original; i++) await sleep(100);
    check((await diskContent("ا.م")) === original, "Ctrl+S لم يحفظ الأصل");
    await waitFor("لا تعديل غير محفوظ", () => (q("save") as HTMLButtonElement | null)?.disabled, 3000);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("إغلاق التبويب", () => !q("tab-ا.م"), 3000);
    return "س ← قيمة في 3 مواضع، والنص والتعليق كما هما، و«ص» مرفوض، والحقل س ← سين في 3 مواضع";
  }],

  ["متعدد: «إصلاح الصيغة القديمة» على ملف مستورَد يعمل على ذلك الملف", async () => {
    await openFile("متعدد/قديمه.م");
    const before = editorText();
    const disk = await diskContent("متعدد/قديمه.م");
    // الصيغ القديمة: أخطاء منذ 0.8.0، وتحذيرات قبله
    await waitFor("تشخيصات المكتبة القديمة", () => ((problemsCount()?.[0] ?? 0) + (problemsCount()?.[1] ?? 0)) >= 2, 8000);
    await sleep(800);
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    const intType = commonTypes(hooks().tables()).int;
    check(editorText().includes(`ا ${intType} = 0`) && editorText().includes(`ب ${intType} = 0`), `الناتج: ${editorText()}`);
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
    await waitFor("تقرير إصلاح ملف في مجلد فرعي", () => /هندسة\.م: لا صيغ قديمة/.test(infoText()), 10000);
    check(editorText() === nested, "تغيّر ملف بلا صيغ قديمة");
  }],

  ...rtlTests,
  ...terminalTests,

  // ------------------------------------------------------------ زر التشغيل في الطرفية

  ["تشغيل: يحفظ الملف ثم يكتب الأمر في الطرفية النشطة", async () => {
    await openFile("عربي.م");
    const original = editorText();
    await setEditorText('اطبع("مرحبا من زر التشغيل")\n');
    await waitFor("غير محفوظ", () => headerText().includes("غير محفوظ"), 3000);
    const tabs = document.querySelectorAll('[data-testid="term-tab"]').length;
    await runAndWaitStart();
    const kind = await waitExit();
    check(kind === "ok", `الحالة ${kind}`);
    check((await diskContent("عربي.م")).includes("مرحبا من زر التشغيل") && !headerText().includes("غير محفوظ"), "لم يُحفظ قبل التشغيل");
    check(/\$meem 'عربي\.م'/.test(terminal().replace(/ +\n/g, "\n")), `سطر الأمر: ${JSON.stringify(terminal().split("\n").slice(0, 3))}`);
    check(/^مرحبا من زر التشغيل$/m.test(terminal()), "ناتج البرنامج");
    check(document.querySelectorAll('[data-testid="term-tab"]').length === tabs, "فُتح تبويب جديد والطرفية النشطة خاملة");
    check(q("main-file")!.textContent!.includes("عربي.م") && q("run-status")!.textContent!.includes("انتهى"), "شريط الحالة");
    await shot("r1-run-ok");
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("حفظ الأصل", () => !headerText().includes("غير محفوظ"));
  }],

  ["تشغيل: اسم ملف فيه فراغات وأقواس وعلامة اقتباس يُقتبس صحيحاً", async () => {
    const name = "مجلد فراغ/برنامج it's (1).م";
    await newFile(name);
    await setEditorText('اطبع("اسم صعب يعمل")\n');
    await runAndWaitStart();
    check((await waitExit()) === "ok", "الحالة");
    check(/^اسم صعب يعمل$/m.test(terminal()), `الناتج: ${JSON.stringify(terminal().slice(0, 300))}`);
    check(terminal().includes(`meem 'مجلد فراغ/برنامج it'\\''s (1).م'`), "الاقتباس في سطر الأمر");
    await shot("r2-quoted-path");
  }],

  ["تشغيل بمدخلات: تفاعلياً في الطرفية، وبإدخال جاهز من ملف .in", async () => {
    // الوضع «نهائي» طوال الاختبار: منذ 0.7.0 يلحق --debug-mem (وضع التطوير) بالخرج تقرير ما لم يُحرَّر، فيدفع
    // سطر الأمر والملخص خارج الشاشة التي يقرؤها الاختبار
    const before = await invoke<Settings>("get_settings");
    await invoke("set_settings", { settings: { ...before, run_profile: "final" } });
    try {
      await openFile("تفاعلي.م");
      await runAndWaitStart();
      await waitFor("السؤال الأول", () => /ما اسمك؟/.test(terminal()), 20000);
      await termSend("سارة\r");
      await waitFor("الرد", () => /اهلا سارة/.test(terminal()) && /عمرك؟/.test(terminal()));
      await termSend("30\r");
      await waitFor("الناتج", () => /^31$/m.test(terminal()));
      check(statusKind() === "running", "انتهى قبل نهاية الإدخال");
      await shot("r3a-interactive");
      await termKey("d", { ctrlKey: true, code: "KeyD" });        // نهاية الإدخال
      check((await waitExit()) === "ok", "الحالة بعد Ctrl+D");
      check(/\[\]/.test(terminal()), "اقرأ() بعد نهاية الإدخال");
      // الإدخال الجاهز: يُحرَّر من نافذته ويُوجَّه إلى البرنامج عند التشغيل
      await click("preset-toggle");
      await typeInto("preset-text", "منى\n41\nاخر سطر\n");
      await click("preset-save");
      await waitFor("إغلاق نافذة الإدخال", () => !q("preset-modal"));
      await runAndWaitStart();
      check((await waitExit()) === "ok", "الحالة مع الإدخال الجاهز");
      check(/< 'تفاعلي\.in'/.test(terminal()) && /اهلا منى/.test(terminal()) && /عمرك؟ 42$/m.test(terminal()) && /\[اخر سطر\]/.test(terminal()),
        `الناتج: ${JSON.stringify(terminal().slice(0, 400))}`);
      await shot("r3b-preset-input");
      // برنامج المستخدم الطويل بملف إدخاله: يتم حتى ملخصه
      await openFile("اختبار_الخطوة2.م");
      await runAndWaitStart();
      const kind = await waitExit(60000);
      const summary = /نجح: \d+ +\| +فشل: \d+[^\n]*/.exec(terminal())?.[0] ?? "(لا ملخص)";
      check(/تخطي: 0/.test(summary) && (kind === "ok" || kind === "warnings"), `${kind} ${summary}`);
      return summary;
    } finally {
      await invoke("set_settings", { settings: { ...(await invoke<Settings>("get_settings")), run_profile: before.run_profile } });
    }
  }],

  ["تشغيل بخطأ ترجمة: رمز الخروج 2، ورابط الموضع يفتح الملف عند السطر", async () => {
    await openFile("خطأ_كود.م");
    await runAndWaitStart();
    check((await waitExit()) === "compile", "رمز الخروج");
    check(/\[خطأ دلالي( E\d{4})?\]/.test(terminal()) && terminal().includes("تلميح"), "رسالة الخطأ ناقصة");
    await shot("r4-compile-error");
    await openFile("ا.م");
    const link = await waitFor("رابط الموضع", () => document.querySelector<HTMLElement>(".tlink"));
    check(link.textContent === "سطر 1:6", `نص الرابط: ${link.textContent}`);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح ملف الخطأ", () => headerText().includes("خطأ_كود.م") && hooks().view());
    await waitFor("المؤشر عند الخطأ", () => cursorLineCol().join(":") === "1:6", 3000);
  }],

  ["تشغيل بخطأ تشغيل: ما طُبع قبله يبقى، رمز الخروج 3، والرابط يعمل", async () => {
    await openFile("انهيار.م");
    await runAndWaitStart();
    check((await waitExit()) === "runtime", "رمز الخروج");
    const text = terminal();
    for (const line of ["سطر 1", "سطر 2", "سطر 3", "[خطأ تشغيل", "القسمة على صفر"]) check(text.includes(line), `مفقود: ${line}`);
    check(text.indexOf("سطر 3") < text.indexOf("[خطأ تشغيل") && !text.includes("لا يظهر"), "الترتيب أو الاستمرار بعد الخطأ");
    await shot("r5-runtime-error");
    const link = [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-line") === "5")!;
    await openFile("ا.م");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح ملف خطأ التشغيل", () => headerText().includes("انهيار.م") && hooks().view());
    await waitFor("المؤشر عند القسمة", () => cursorLineCol()[0] === 5, 3000);
  }],

  ["تشغيل متعدد الملفات: روابط «ملف.م:سطر:عمود» و«ملف.م، سطر N» تفتح الملف الصحيح", async () => {
    await openFile("متعدد/15_خطأ_تشغيل_في_مكتبة.م");
    await runAndWaitStart();
    check((await waitExit()) === "runtime", "رمز الخروج");
    const link = await waitFor("رابط ملف المكتبة", () =>
      [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-file") === "عامة.م"));
    check(link.textContent === "عامة.م:5:12", `نص الرابط: ${link.textContent}`);
    await shot("r6-runtime-in-library");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح المكتبة من الرابط", () => headerText().includes("متعدد/عامة.م") && hooks().view());
    await waitFor("المؤشر عند سطر الخطأ", () => cursorLineCol().join(":") === "5:12", 3000);
    await openFile("متعدد/14_خطأ_في_مكتبة.م");
    await runAndWaitStart();
    check((await waitExit()) === "compile", "رمز الخروج");
    const links = [...document.querySelectorAll<HTMLElement>(".tlink")].map((e) => `${e.getAttribute("data-file")}:${e.getAttribute("data-line")}`);
    // (الشاشة تعرض آخر الأسطر: الخطأ الثاني وملاحظته؛ الأول صعد إلى السجل)
    check(links.includes("14_خطأ_في_مكتبة.م:5") && links.includes("عامة.م:3"), `روابط الطرفية: ${links}`);
    [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-file") === "عامة.م")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح المكتبة من الملاحظة", () => headerText().includes("متعدد/عامة.م") && hooks().view());
    await waitFor("المؤشر عند سطر الملاحظة", () => cursorLineCol()[0] === 3, 3000);
    // نقرة بلا Ctrl تحديد لا انتقال
    await openFile("ا.م");
    [...document.querySelectorAll<HTMLElement>(".tlink")][0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await sleep(400);
    check(headerText().includes("ا.م"), "نقرة بلا Ctrl فتحت الملف");
  }],

  ["تشغيل ثم إيقاف: زر الإيقاف يرسل Ctrl+C (رمز 130)، والواجهة تتفاعل مع برنامج يطبع بغزارة", async () => {
    await newFile("حلقة.م");
    await setEditorText("ع = 0\nطالما صواب:\n    ع += 1\n");
    await runAndWaitStart();
    check(!headerText().includes("غير محفوظ"), "لم يُحفظ قبل التشغيل");
    await checkpoint("loop-running");
    const lag = await maxUiLag(1200);
    check(statusKind() === "running" && q("stop"), "توقف البرنامج وحده أو لا زر إيقاف");
    await shot("r7-running");
    await click("stop");
    const kind = await waitExit(8000);
    await checkpoint("loop-stopped");
    check(kind === "stopped", `بعد الإيقاف: ${kind}`);
    await setEditorText("ع = 0\nطالما صواب:\n    ع += 1\n    اطبع(\"سطر رقم \", ع)\n");
    await runAndWaitStart();
    await waitFor("بدء الطباعة", () => /سطر رقم \d+/.test(terminal()), 15000);
    const floodLag = await maxUiLag(2000);
    await click("stop");
    check((await waitExit(10000)) === "stopped", "لم يتوقف البرنامج الغزير");
    await checkpoint("flood-stopped");
    check(lag < 250 && floodLag < 400, `تأخر الواجهة ${lag}ms / ${floodLag}ms`);
    return `أقصى تأخر للواجهة: صامت ${lag}ms، غزير ${floodLag}ms`;
  }],

  ["تشغيل والطرفية النشطة مشغولة: يُفتح تبويب «تشغيل» ويُعاد استعماله", async () => {
    await showTerminal();
    await termSend("sleep 600\r");
    await sleep(500);
    const before = document.querySelectorAll('[data-testid="term-tab"]').length;
    await openFile("عربي.م");
    await click("run");
    await waitFor("تبويب التشغيل", () => [...document.querySelectorAll('[data-testid="term-tab"]')].some((t) => t.textContent!.includes("تشغيل")), 15000);
    await waitFor("ناتج في تبويب التشغيل", () => /مرحبا بالعالم/.test(terminal()), 20000);
    check(document.querySelectorAll('[data-testid="term-tab"]').length === before + 1, "عدد التبويبات");
    await waitFor("انتهاء", () => statusKind() === "finished");
    await click("run");
    await waitFor("تشغيل ثانٍ في التبويب نفسه", () => (terminal().match(/مرحبا بالعالم/g) ?? []).length >= 2, 20000);
    check(document.querySelectorAll('[data-testid="term-tab"]').length === before + 1, "فُتح تبويب ثالث");
    await waitFor("انتهاء", () => statusKind() === "finished");
    // إغلاق تبويب التشغيل، وإيقاف sleep في الأول
    const closes = [...document.querySelectorAll<HTMLElement>('[data-testid="term-close"]')];
    closes[closes.length - 1].click();
    await sleep(500);
    await termKey("c", { ctrlKey: true, code: "KeyC" });
    await sleep(400);
  }],

  ["خيارات التشغيل: تُكتشف من المجمّع، و --strict يمنع تنفيذ برنامج فيه تحذير", async () => {
    const supported = (await invoke<{ options: { flag: string }[] }>("compiler_options")).options.map((o) => o.flag);
    const shownFlags = () => [...document.querySelectorAll('[data-testid^="settings-flag-"]')]
      .map((e) => e.getAttribute("data-testid")!.slice("settings-flag-".length));
    const flagBox = (flag: string) => q(`settings-flag-${flag}`) as HTMLInputElement | null;
    await openFile("تحذير.م");
    await waitProblems(0, 2, 8000);
    await runAndWaitStart();
    let kind = await waitExit();
    check(kind === "warnings" && /^5$/m.test(terminal()) && /\[تحذير دلالي( E\d{4})?\]/.test(terminal()), `بلا --strict: ${kind}`);
    await click("settings");
    const flags = await waitFor("خيارات المجمّع في الإعدادات", () => (shownFlags().length ? shownFlags() : null), 8000);
    check(flags.join() === supported.join(), `المعروض ${flags} والمجمّع يعلن ${supported}`);
    // المعروض هو ما يعلنه المجمّع (أعلاه)؛ ولا اسم خيار مكتوب هنا إلا --strict الذي يستعمله هذا الاختبار
    // (--wrap-overflow كان مثالاً ثانياً حتى 0.16، ولم يعد في 0.17)
    check(flags.includes("--strict") && flags.length >= 3, `ناقص: ${flags}`);
    for (const managed of ["--check", "--fix", "--json", "--stdin", "--overlay", "--version", "--list-keywords"]) check(!flags.includes(managed), `${managed} معروض`);
    const debugMem = flagBox("--debug-mem");
    check(Boolean(debugMem) === supported.includes("--debug-mem"), "--debug-mem معروض بلا دعم من المجمّع (أو العكس)");
    // ميم 0.10.0 (فيه --release): الكاشف افتراضي في meem نفسه، فلا خيار مفعّل افتراضياً (التشغيل كما يفعله meem)؛
    // وقبله --debug-mem مفعّل افتراضياً في وضع التطوير
    if (debugMem) {
      const detectorDefault = supported.includes("--release");
      check(debugMem.checked === !detectorDefault, `--debug-mem ${debugMem.checked ? "مفعّل" : "غير مفعّل"} افتراضياً (والمجمّع ${detectorDefault ? "فيه" : "بلا"} --release)`);
    }
    await shot("settings-options");
    await typeInto("settings-extra", "--check");
    await click("settings-save");
    await waitFor("رفض الوسيط", () => q("notice")?.textContent?.includes("يديره المحرر"));
    check(q("settings-modal"), "أُغلقت الإعدادات مع وسيط مرفوض");
    (q("notice")!.querySelector(".terminal-close") as HTMLButtonElement).click();
    await typeInto("settings-extra", "");
    flagBox("--strict")!.click();
    await sleep(80);
    await click("settings-save");
    await waitFor("إغلاق الإعدادات", () => !q("settings-modal"));
    let failure: Error | null = null;
    let strictScreen = "";
    try {
      await waitProblems(2, 0);          // الفحص يتبع --strict: التحذيران صارا خطأين
      await runAndWaitStart();
      kind = await waitExit();
      strictScreen = terminal();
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
    check(kind === "compile", `مع --strict: ${kind}`);
    check(strictScreen.includes("بسبب الخيار --strict") && !/^5$/m.test(strictScreen), "الخيار لم يُمرَّر، أو نُفّذ البرنامج");
    await waitProblems(0, 2);
    return flags.join(" ");
  }],

  ...stdlibTests,
  ...bidiTests,
  ...explorerTests,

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

async function stdlibOnly() {
  for (const [name, body] of stdlibTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)}`);
    }
  }
  await report("DONE-NOMEEM");
}

/**
 * وضع «بلا مجمّع»: المحرر يُشغَّل و meem ليس في PATH. تُعرض خطوات التثبيت، والتحرير يبقى ممكناً؛ ثم مجمّع
 * زائف بعقد أحدث (يكتبه سكربت الاختبار) يُختار من الإعدادات: رسالة عدم التوافق.
 */
async function withoutCompiler(project: string) {
  const out: string[] = [];
  try {
    await hooks().openProject(project);
    const message = await waitFor("رسالة غياب المجمّع المضمَّن", () => q("meem-problem"), 15000);
    // نسخة التطوير بلا حزمة: الرسالة تسمّي السبب والأمر الذي يُنفَّذ (لا «لا يوجد مجمّع» مبهمة)
    check(message.textContent!.includes("غير موجودة في") && message.textContent!.includes("scripts/pin-bundle.sh") && message.textContent!.includes("MEEM_BUNDLE="), message.textContent!);
    check(q("env-info")!.getAttribute("data-ok") === "false", q("env-info")!.textContent!);
    await waitFor("قائمة الملفات", () => q("file-ا.م"));
    // الرسالة فيها الأمر الدقيق لهذه الحالة، مفتوحة بحدّ أقصى للارتفاع، وتُطوى إلى سطر واحد
    const box = () => q("meem-problem")!.getBoundingClientRect();
    check(box().height <= window.innerHeight * 0.27 + 2, `رسالة الإعداد أعلى من حدّها: ${box().height}`);
    await shot("dev-no-bundle-message");
    q("meem-problem-more")!.click();
    await sleep(150);
    const textHeight = q("meem-problem")!.querySelector(".notice-text")!.getBoundingClientRect().height;
    check(textHeight <= 28 && box().height <= 52, `الرسالة المطوية ليست سطراً واحداً: النص ${textHeight} والشريط ${box().height}`);
    await shot("dev-no-bundle-collapsed");
    q("meem-problem-more")!.click();
    await openFile("ا.م");
    await setEditorText("# التحرير يعمل بلا مجمّع\nاطبع(1)\n");
    check(editorText().includes("بلا مجمّع"), "التحرير معطّل بلا مجمّع");
    await sleep(1500);
    check(!q("problems") || problemsCount()?.join() === "0,0", "فحص بلا مجمّع");
    await shot("no-meem");
    out.push("PASS نسخة التطوير بلا حزمة مثبَّتة: الرسالة تذكر الأمر الدقيق (scripts/pin-bundle.sh)، والتحرير يعمل");
    // مجمّع عقده أحدث مما يدعمه المحرر
    const settings = await invoke<Record<string, unknown>>("get_settings");
    // تغيير المجمّع المخصص يعيد الفحص وحده في الخلفية
    await invoke("set_settings", { settings: { ...settings, meem_path: import.meta.env.VITE_E2E_FAKE_MEEM } });
    await waitFor("رسالة عدم توافق العقد", () => q("meem-problem")?.textContent?.includes("أحدث من المحرر"), 10000);
    check(/عقد أدواته 99/.test(q("meem-problem")!.textContent!), q("meem-problem")!.textContent!);
    await shot("contract-mismatch");
    out.push("PASS مجمّع بعقد أحدث: رسالة عدم التوافق");
    // مسار في الإعدادات لا يشير إلى ملف
    await invoke("set_settings", { settings: { ...settings, meem_path: "/لا/وجود/له/meem" } });
    await waitFor("رسالة المسار الخاطئ", () => q("meem-problem")?.textContent?.includes("لا يشير إلى ملف"), 10000);
    out.push("PASS مجمّع مخصص مساره خاطئ: رسالة واضحة بلا رجوع صامت إلى غيره");
  } catch (err) {
    out.push(`FAIL بلا مجمّع — ${(err as Error).message}`);
  }
  for (const line of out) await report(line);
  await report("DONE-NOMEEM");
}

export async function runScenario() {
  const project = import.meta.env.VITE_E2E_PROJECT as string;
  await waitFor("جاهزية الواجهة", () => (window as unknown as { __mce?: Hooks }).__mce && q("open-folder"));
  await report(`START ${new Date().toISOString()}`);
  if (import.meta.env.VITE_E2E_MODE === "nomeem") return void (await withoutCompiler(project));
  if (import.meta.env.VITE_E2E_MODE === "rtl") {
    await hooks().openProject(project);
    return void (await rtlOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "bidi") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await bidiOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "crash1" || import.meta.env.VITE_E2E_MODE === "crash2") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    const crash = await import("./crash");
    return void (await (import.meta.env.VITE_E2E_MODE === "crash1" ? crash.crashPhase1() : crash.crashPhase2()));
  }
  if (import.meta.env.VITE_E2E_MODE === "stdlib") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await stdlibOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "build") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await buildOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "terminal") {
    // حالات الطرفية وحدها (tests/e2e/run.sh --terminal)
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    let failed = 0;
    for (const [name, body] of terminalTests) {
      try {
        const note = await body();
        await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
      } catch (err) {
        failed += 1;
        await report(`FAIL ${name} — ${(err as Error).message}`);
      }
    }
    await report(`NOTE الطرفية: فشل ${failed} من ${terminalTests.length}`);
    return void (await report("DONE-NOMEEM"));
  }
  if (import.meta.env.VITE_E2E_MODE === "problems") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await problemsOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "bundle") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await bundleOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "explorer") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-ا.م"));
    return void (await explorerOnly());
  }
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
      await report(`FAIL ${name} — ${(err as Error).message} [الحالة=${statusKind()}، آخر الطرفية=${tail}]`);
      // نعيد الواجهة إلى حالة نظيفة قدر الإمكان قبل الاختبار التالي
      if (statusKind() === "running") q("stop")?.click();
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
