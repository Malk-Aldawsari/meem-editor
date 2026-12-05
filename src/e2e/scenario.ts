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
  const row = await waitFor(`row ${name} in tree`, () => q(`file-${name}`));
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
  const warned = /\[semantic warning/.test(screenText());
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
const USE_AFTER_FREE = "// قائمة تُستعمل بعد تحريرها عبر اسم آخر\nq = [1, 2, 3]\nb = q\nfree(q)\nc = [7, 6, 5]\nprint(b[0], \" \", len(b))\n";

// ------------------------------------------------------------ لاختبارات الاختصارات
const SHORTCUT_SAMPLE = "x = 1\ny = x + 1\nprint(x, y)\n";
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

  ["التلوين: كل كلمات اللغة وصيغها في all_language.me تُصنَّف وتُلوَّن", async () => {
    await openFile("all_language.me");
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
    const deprecatedOperator = (op: { symbol: string; description?: string }) => /deprecated/i.test(op.description ?? "") && !editorText().includes(` ${op.symbol} `);
    for (const op of info.operators) if (!/^[A-Za-z]+$/.test(op.symbol) && !deprecatedOperator(op)) expect(op.symbol, "operator");
    for (const p of info.punctuation) expect(p, "punctuation");
    // صيغ بعينها
    expect("1.75", "number"); expect("3.14", "number"); expect("0.5", "number"); expect("25", "number");
    expect("42", "number"); expect("7", "number");
    expect("'م'", "character"); expect("'\\n'", "character"); expect("'\\''", "character");
    // رموز الهروب المتجاورة تُدمج في عقدة واحدة، فنبحث عن كل واحد داخل عقد الهروب
    const escapes = all.filter(([, k]) => k === "langEscape").map(([t]) => t).join(" ");
    for (const esc of ["\\n", "\\t", '\\"', "\\\\"]) if (!escapes.includes(esc)) missing.push(`${esc}→escape`);
    expect("add", "definition"); expect("point", "definition"); expect("add", "call"); expect("point", "call");
    expect("counter", "variable");
    // حقول الهيكل (في تعريفه وبعد النقطة) فئة مستقلة، ونوع الحقل نوع
    expect("x2", "field"); expect("y", "field");
    check(missing.length === 0, `غير مصنّف كما يجب: ${missing.join(" ؛ ")}`);

    // كلمات ليست من اللغة أو خارج صيغتها لا تُلوَّن كمفتاحية
    // «خطأ» اسم عادي في برنامج المجمّع قبل 0.7.0، وكلمة محجوزة منذ 0.7.0 (قيمة خطأ.اسم)
    if (!info.keywords.some((k) => k.word === "error")) {
      check([...kindsOf.get("error")!].join() === "langVariable", `error lwnt kklma from language: ${[...kindsOf.get("خطأ")!]}`);
    }
    if (absent.length) await report(`NOTE كلمات لا يحويها all_language.me: ${absent.join("، ")}`);
    // «عام» سياقية حتى 0.10 (مفتاحية في التصريح ومتغير خارجه)، ومحجوزة منذ 0.11 (مفتاحية حيث وردت)
    if (info.keywords.find((k) => k.word === "global")?.contextual) {
      check(kindsOf.get("global")?.has("langVariable") && kindsOf.get("global")?.has("langKeyword"), "global: yjb an tkwn mftahya in declaration wmtghyra kharjh");
    } else {
      check([...(kindsOf.get("global") ?? [])].join() === "langKeyword", `global: ${[...(kindsOf.get("عام") ?? [])]}`);
    }
    // نوع العدد الصحيح (عدد حتى 0.11، عدد64 منذ 0.12): نوع في التصريح ودالة تحويل عند الاستدعاء
    const intName = commonTypes(hooks().tables()).int ?? "i64";
    check(kindsOf.get(intName)?.has("langBuiltin") && kindsOf.get(intName)?.has("langType"), `${intName}: kind in declaration wdala at call`);
    const invalid = all.filter(([, k]) => k === "langInvalid").map(([t]) => t);
    check(invalid.length === 0, `رموز عُدّت غير صالحة: ${invalid.join(" ")}`);
    check(all.some(([t, k]) => k === "langComment" && t.startsWith("// ----")), "التعليقات غير مصنّفة");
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
      if (i < 0) throw new Error(`no has ${needle}`);
      return i;
    };
    const probes: Record<string, number> = {
      comment: at("// ملف"), variable: at("stopped = "), type: at("str = "), string: at('"علي"') + 1,
      character: at("'م'"), number: at("25"), constant: at("true"), keyword: at("const t"),
      operator: at("= \"علي\""), escape: at("\\n"), builtin: at("copy("), punctuation: at("[1, 2"),
      logicOperator: at("and age"), definition: at("add(a i64"), call: at("add(n.x2"), field: at("n.x2") + 2,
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

  ["الإزاحة: تلقائية بعد ':'، وعكسية عند else، و Tab = 4 مسافات", async () => {
    await newFile("ازاحة.me");
    cursorToEnd();
    await typeText("func f(x i64) i64:");
    await pressKey("Enter", 13);
    await typeText("if x > 1:   // تعليق بعد النقطتين");
    await pressKey("Enter", 13);
    await typeText("return 1");
    await pressKey("Enter", 13);
    check(editorText() === "func f(x i64) i64:\n    if x > 1:   // تعليق بعد النقطتين\n        return 1\n        ", JSON.stringify(editorText()));
    await typeText("else");
    check(editorText().endsWith("\n    else"), `لم تُزَح عكسياً: ${JSON.stringify(editorText().split("\n").pop())}`);
    await typeText(":");
    await pressKey("Enter", 13);
    check(editorText().endsWith("    else:\n        "), "لا إزاحة بعد else:");
    await typeText('return "نص فيه : نقطتان"');
    await pressKey("Enter", 13);
    check(editorText().endsWith("\"\n        "), "azyh from ':' inside str");
    // Tab: إلى مضاعف 4 التالي، و Shift+Tab يعيد مستوى
    await typeText("x");
    await pressKey("Tab", 9);
    check(editorText().endsWith("        x   "), `Tab: ${JSON.stringify(editorText().split("\n").pop())}`);
    await pressKey("Tab", 9);
    check(editorText().endsWith("        x       "), "Tab ثانية لم تضف 4");
    await pressKey("Tab", 9, true);
    check(editorText().endsWith("    x       "), `Shift+Tab: ${JSON.stringify(editorText().split("\n").pop())}`);
    // else في المستوى الأعلى
    await setEditorText("if true:\n    print(1)\n    ");
    cursorToEnd();
    await typeText("else");
    check(editorText() === "if true:\n    print(1)\nelse", JSON.stringify(editorText()));
  }],

  ["الإكمال التلقائي: كلمات اللغة + أسماء الملف، وتلميح صيغة الدالة المدمجة", async () => {
    await setEditorText("func square_area(side i64) i64:\n    return side * side\nstruct square:\n    width i64\nsquare_total = 5\n");
    cursorToEnd();
    await typeText("squ");
    let labels = await completionLabels();
    check(labels.includes("square_area") && labels.includes("square_total") && labels.includes("square"), `أسماء الملف: ${labels.slice(0, 12)}`);
    await setEditorText("x = 1\n");
    cursorToEnd();
    await typeText("re");
    labels = await completionLabels();
    for (const w of ["read_line", "replace", "return"]) check(labels.includes(w), `ناقص في الإكمال: ${w} (${labels})`);
    check(!labels.includes("error"), "اقتُرحت كلمة ليست من اللغة");
    const view = hooks().view()!;
    await setEditorText("x = 1\n");
    cursorToEnd();
    await typeText("pr");
    await completionLabels();
    const print = currentCompletions(view.state).find((c) => c.label === "print")!;
    check(String(print.info).includes("print(") , "لا صيغة في معلومات الإكمال");
    // داخل نص: لا إكمال
    await setEditorText('x = "r');
    cursorToEnd();
    startCompletion(view);
    await sleep(500);
    check(completionStatus(view.state) !== "active", "ظهر الإكمال داخل نص");
    // تلميح الصيغة داخل قوسي دالة مدمجة
    await setEditorText("x = substr(");
    cursorToEnd();
    const tip = await waitFor("تلميح الصيغة", () => document.querySelector(".lang-tooltip")?.textContent, 3000);
    // نص الصيغة من وصف المجمّع نفسه (منذ 0.7.0 فيها مخصص اختياري)
    const usage = hooks().tables().builtins.get("substr")!.usage.split("   ")[0];
    check(tip.includes(usage) && tip.includes("substr(text, start"), `التلميح: ${tip} (المتوقع: ${usage})`);
    await shot("signature");
    await setEditorText("x = add(");
    cursorToEnd();
    await sleep(300);
    check(!document.querySelector(".lang-tooltip"), "تلميح لدالة غير مدمجة");
    await setEditorText("// indentation file\n");
  }],

  ["تلميح عند المرور بالمؤشر فوق دالة مدمجة", async () => {
    await setEditorText('print(len("نص"))\n');
    const view = hooks().view()!;
    const pos = view.state.doc.toString().indexOf("len") + 1;
    const coords = view.coordsAtPos(pos)!;
    const init = { clientX: (coords.left + coords.right) / 2, clientY: (coords.top + coords.bottom) / 2, bubbles: true };
    view.contentDOM.dispatchEvent(new MouseEvent("mousemove", init));
    const tip = await waitFor("تلميح المرور", () => document.querySelector(".cm-tooltip-hover .lang-tooltip")?.textContent, 3000);
    check(tip.includes(hooks().tables().builtins.get("len")!.usage) && tip.includes("i64"), `التلميح: ${tip}`);
    view.contentDOM.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    await setEditorText("// indentation file\n");
  }],

  ["الإكمال في موضع النوع وبعد النقطة، وقالب الهيكل", async () => {
    const program = "struct point:\n    x i64\n    y i64\nm pointer[point] = new(point(1, 2))\n";
    await setEditorText(program);
    cursorToEnd();
    await typeText("print(m.");
    let labels = await completionLabels();
    check(labels.join() === "x,y", `حقول ما يشير إليه المؤشر: ${labels}`);
    await setEditorText(program + "q list[");
    cursorToEnd();
    labels = await completionLabels();
    const { info } = hooks().tables();
    check(labels.includes("point") && info.types.every((t) => labels.includes(t.word)), `أنواع داخل [ ]: ${labels}`);
    check(!labels.includes("print") && !labels.includes("m"), `not alanwaa in pos type: ${labels}`);
    await setEditorText(program + "fresh ");
    cursorToEnd();
    labels = await completionLabels();
    check(labels.includes("point") && labels.includes("pointer") && !labels.includes("print"), `بعد اسم المتغير: ${labels}`);
    // القالب: يُدرج بإزاحته، ومواضعه تُملأ بالكتابة
    await setEditorText("");
    cursorToEnd();
    await typeText("st");
    await completionLabels();
    const view = hooks().view()!;
    const index = currentCompletions(view.state).findIndex((c) => c.detail === "template" && c.label === "struct");
    check(index >= 0, "لا قالب للهيكل في أول السطر");
    view.dispatch({ effects: setSelectedCompletion(index) });
    await sleep(250);          // القائمة تتجاهل القبول في لحظة ظهورها (حماية من ضغطة غير مقصودة)
    check(acceptCompletion(view), "لم يُقبل القالب");
    await sleep(150);
    // نوع الحقل كما يصفه المجمّع (عدد حتى 0.11، عدد64 منذ 0.12)
    const intType = commonTypes(hooks().tables()).int;
    check(editorText() === `struct Name:\n    field ${intType}`, `القالب أدرج: ${JSON.stringify(editorText())}`);
    // الموضع الأول محدَّد: الكتابة تستبدله
    view.dispatch(view.state.replaceSelection("player"));
    await sleep(80);
    check(editorText().startsWith("struct player:"), `awl pos in alqalb: ${JSON.stringify(editorText())}`);
    await shot("snippet");
    await setEditorText("// indentation file\n");
  }],

  ["الفحص أثناء الكتابة: علامات الأخطاء والتحذيرات مع التلميح، بلا حفظ ولا تنفيذ", async () => {
    await openFile("code_error.me");
    await waitProblems(1, 0);
    let diags = await waitFor("علامات المحرر", () => (editorDiagnostics().length ? editorDiagnostics() : null), 3000);
    check(diags.length === 1 && diags[0].severity === "error" && diags[0].text === "not_defined", JSON.stringify(diags));
    // العلامات تبقى بعد إعادة رسم الواجهة (فتح وإغلاق لوحة مثلاً)
    await click("problems");
    await click("problems");
    await sleep(200);
    check(editorDiagnostics().length === 1, "اختفت العلامات بعد إعادة رسم الواجهة");
    check(diags[0].message.includes("is not defined") && diags[0].message.includes("hint:"), diags[0].message);
    check(document.querySelector(".cm-lintRange-error") && document.querySelector(".cm-lint-marker-error"), "لا علامة خطأ مرسومة");
    const before = await diskContent("code_error.me");

    const t0 = Date.now();
    // تحذير يبقى تحذيراً في كل إصدار: تعريف يحجب اسماً مستورداً (E0271). («تعبير بلا عمل» كان تحذيراً وصار خطأ في 0.17.)
    const { float: floatType } = commonTypes(hooks().tables());
    await setEditorText(`import math\nprint("لا يُنفَّذ")\nvalue = 5\nfunc sqrt(x ${floatType}) ${floatType}:\n    return x\nprint(value2 + 1)\n`);
    await sleep(500);
    check(problemsCount()![0] === 1 && problemsCount()![1] === 0, "فُحص قبل مرور ثانية من التوقف عن الكتابة");
    await waitProblems(1, 1);
    const waited = Date.now() - t0;
    diags = await waitFor("علامات المحرر", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    const error = diags.find((d) => d.severity === "error")!;
    const warning = diags.find((d) => d.severity === "warning")!;
    check(error.text === "value2" && error.message.includes("did you mean 'value'?"), JSON.stringify(error));
    check(warning && document.querySelector(".cm-lintRange-warning"), "لا علامة تحذير");
    check((await diskContent("code_error.me")) === before, "الفحص كتب على القرص");
    check(!terminal().includes("لا يُنفَّذ"), "الفحص نفّذ البرنامج");

    await setEditorText("x = 5\nprint(x)\n");
    await waitProblems(0, 0);
    await sleep(200);
    check(editorDiagnostics().length === 0 && !document.querySelector(".cm-lintRange-error"), "بقيت علامات بعد التصحيح");
    // خطأ نحوي بعد نهاية السطر، وخطأ لفظي
    await setEditorText("if true\n    print(1)\n");
    await waitProblems(1, 0);
    await waitFor("علامة الخطأ النحوي", () => editorDiagnostics()[0]?.message.includes("syntax"));
    await setEditorText('x = "str not closed\n');
    await waitFor("علامة الخطأ اللفظي", () => editorDiagnostics()[0]?.message.includes("lexical"));
    check(editorDiagnostics()[0].text.startsWith('"str'), JSON.stringify(editorDiagnostics()[0]));
    await shot("diagnostics-source");
    await setEditorText(before);
    await waitProblems(1, 0);
    return `ظهرت النتيجة بعد ${waited}ms من آخر تعديل`;
  }],
];

/** الوحدات القياسية والدوال الجديدة وأخطاء الترجمة الجديدة (المجمّع 0.5.2): كل ما يُعرض مأخوذ من المجمّع. */
const stdlibTests: Test[] = [
  ["الوحدات والدوال الجديدة: التلوين والإكمال والتشخيص من المجمّع (نظام، ملفات، عشوائي، رياضيات، انتهى_الدخل)", async () => {
    await openFile("std_modules.me");
    const program = editorText();
    await waitProblems(0, 0, 20000);
    const imported = ["os", "fs", "random", "math"];
    // الوحدات كما يعلنها المجمّع (--list-modules): الأربع قياسية
    const found = await invoke<{ modules: { name: string; origin: string }[] }>("available_modules", { name: "std_modules.me" });
    const standard = found.modules.filter((m) => m.origin === "standard").map((m) => m.name);
    for (const module of imported) check(standard.includes(module), `ليست وحدة قياسية عند المجمّع: ${module} (${standard})`);
    // التلوين: اسم الوحدة وحدة، والدالة المدمجة الجديدة مدمجة (من --list-keywords)
    const all = tokens();
    const kinds = (text: string) => [...new Set(all.filter(([t]) => t === text).map(([, k]) => k))].join();
    for (const module of imported) check(kinds(module) === "langModule", `تصنيف ${module}: ${kinds(module)}`);
    check(hooks().tables().builtins.has("eof"), "المجمّع لا يعلن انتهى_الدخل في builtins");
    check(kinds("eof") === "langBuiltin", `tsnyf eof: ${kinds("انتهى_الدخل")}`);
    const moduleColor = await colorAt(program.indexOf("os.monotonic"));
    const builtinColor = await colorAt(program.indexOf("eof()"));
    const variableColor = await colorAt(program.indexOf("my_args ="));
    check(new Set([moduleColor, builtinColor, variableColor]).size === 3, `ألوان غير مميَّزة: ${moduleColor} ${builtinColor} ${variableColor}`);
    // التشخيص: عضو لا تحويه الوحدة، وإسناد إلى ثابت وحدة، بموضعهما
    await setEditorText(program.replace("os.exit(0)", "os.not_present()\nmath.pi = 3.0"));
    await waitProblems(2, 0, 15000);
    await waitFor("تشخيصا الوحدات في المحرر", () => editorDiagnostics().filter((d) => d.severity === "error").length === 2, 8000);
    const diags = editorDiagnostics().filter((d) => d.severity === "error");
    const missing = diags.find((d) => d.message.includes("does not hold"));
    const assigned = diags.find((d) => d.message.includes("math.pi"));
    check(missing?.text === "not_present", `موضع العضو المجهول: ${JSON.stringify(diags)}`);
    check(assigned && editorText().slice(0, assigned.from).split("\n").length === program.split("\n").length, `موضع الإسناد إلى الثابت: ${JSON.stringify(assigned)}`);
    hooks().view()!.dispatch({ effects: EditorView.scrollIntoView(missing.from, { y: "center" }) });
    await sleep(300);
    await shot("n1-stdlib-diagnostics");
    // الإكمال: أعضاء كل وحدة من --list-module
    const expected: Record<string, string[]> = {
      os: ["args", "env", "exit", "time", "monotonic"],
      fs: ["read_file", "write_file", "append_file", "file_exists"],
      random: ["seed", "randint", "float"],
      math: ["sqrt", "pow", "round", "gcd", "pi", "e"],
    };
    const counts: string[] = [];
    for (const module of imported) {
      await setEditorText(program);
      cursorToEnd();
      await typeText(`\nx = ${module}.`);
      const labels = await completionLabels();
      for (const member of expected[module]) check(labels.includes(member), `missing in ikmal ${module}: ${member} (${labels})`);
      check(!labels.includes("print") && !labels.includes("if"), `كلمات اللغة بين أعضاء ${module}`);
      counts.push(`${module} ${labels.length}`);
    }
    await shot("n2-stdlib-completion");
    // بعد «استورد»: الوحدات القياسية كلها؛ وفي أول الجملة: الدالة المدمجة الجديدة
    await setEditorText("import ");
    cursorToEnd();
    let labels = await completionLabels();
    for (const module of standard) check(labels.includes(module), `missing after import: ${module} (${labels})`);
    await setEditorText("x = 1\n");
    cursorToEnd();
    await typeText("eo");
    labels = await completionLabels();
    check(labels.includes("eof"), `eof lyst in alikmal: ${labels}`);
    await setEditorText(program);
    await waitProblems(0, 0, 15000);
    return counts.join("، ");
  }],

  ["أخطاء الترجمة الجديدة: حالات على كسر، حقل بلا قيمة افتراضية بعد حقل له قيمة، وحدة ليست UTF-8: تشخيص بموضعه", async () => {
    await openFile("a.me");
    const original = editorText();
    const at = (d: { from: number }) => { const line = hooks().view()!.state.doc.lineAt(d.from); return `${line.number}:${d.from - line.from + 1}`; };
    const only = async (what: string) => {
      await waitProblems(1, 0, 15000);
      // عدّاد المشاكل يسبق رسم التشخيص في المحرر بلحظة
      await waitFor(`tshkhys in freed: ${what}`, () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
      const errors = editorDiagnostics().filter((d) => d.severity === "error");
      check(errors.length === 1, `${what}: ${JSON.stringify(errors)}`);
      return errors[0];
    };
    // 1) حالات على كسر: الخطأ عند المتغير في سطر «حالات»
    await setEditorText('x = 1.5\nmatch x:\n    case 1.5:\n        print("ا")\n    case _:\n        print("ب")\n');
    const cases = await only("match by float");
    check(cases.message.includes("fraction") && cases.message.includes("match") && at(cases) === "2:7" && cases.text === "x", `match by float: ${at(cases)} ${JSON.stringify(cases)}`);
    check(cases.message.includes("compare with"), `تلميح المجمّع غير معروض: ${cases.message}`);
    await openProblems();
    const rowsText = () => [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')].map((r) => r.textContent).join(" | ");
    const row = await waitFor("صف المشكلة", () => {
      const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')];
      return rows.length === 1 ? rows[0] : null;
    }).catch(() => { throw new Error(`صفوف القائمة ليست صفاً واحداً: ${rowsText()}`); });
    check(row.textContent!.includes("a.me:2:7"), row.textContent!);
    await shot("n3-cases-on-float");
    // 2) حقل بلا قيمة افتراضية بعد حقل له قيمة: الخطأ عند اسم الحقل
    const intType = commonTypes(hooks().tables()).int;
    await setEditorText(`struct point:\n    x ${intType} = 1\n    y ${intType}\nprint(1)\n`);
    await waitFor("تشخيص الحقل", () => editorDiagnostics().some((d) => d.message.includes("no default value")), 15000);
    const field = await only("حقل بلا قيمة افتراضية");
    check(at(field) === "3:5" && field.text === "y" && field.message.includes("'x'"), `الحقل: ${at(field)} ${JSON.stringify(field)}`);
    await waitFor("صف الحقل", () => document.querySelector<HTMLElement>('[data-testid="problem"]')?.textContent?.includes("a.me:3:5"));
    await shot("n4-field-default-order");
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    // 3) استيراد وحدة ليست UTF-8: الخطأ عند سطر الاستيراد، والملف نفسه لا يُفتح نصاً
    await openFile("encoding/imports.me");
    const encoding = await only("وحدة ليست UTF-8");
    check(encoding.message.includes("broken.me") && encoding.message.includes("UTF-8") && at(encoding) === "1:1", `الترميز: ${at(encoding)} ${JSON.stringify(encoding)}`);
    await waitFor("صف الترميز", () => document.querySelector<HTMLElement>('[data-testid="problem"]')?.textContent?.includes("imports.me:1:1"));
    await shot("n5-import-not-utf8");
    const refused = await invoke("read_file", { name: "encoding/broken.me" }).then(() => "", (e) => String(e));
    check(refused.includes("UTF-8"), `فتح ملف ليس UTF-8: ${refused}`);
    await closeProblems();
    return `${cases.message.slice(0, 40)} · ${field.message.slice(0, 40)} · ${encoding.message}`;
  }],

  // ------------------------------------------------------------ المجمّع 0.6.0

  ["تجاوز المكدس (0.6.0): رمز 3 ورسالة بلا دالة ولا سطر؛ زر التشغيل والطرفية لا يعلقان، والتشغيل التالي يعمل", async () => {
    await openFile("stack.me");
    const started = Date.now();
    await runAndWaitStart();
    check((await waitExit(60000)) === "runtime", "char exit not2 3");
    // خطأ تشغيل بلا موضع (E0342): في القائمة وفي العدّاد للملف كله
    await waitFor("العدّاد يحسب تجاوز المكدس", () => problemsCount()?.[0] === 1, 5000).catch(() => {
      throw new Error(`counter after skip almkds: ${problemsCount()}`);
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const text = terminal();
    // الوسم بمعرّف الرسالة منذ 0.8.0: [خطأ تشغيل E0xxx]
    check(/\[runtime error( E\d{4})?\]/.test(text) && text.includes("the recursion depth was exceeded"), `message skip almkds: ${text.slice(-300)}`);
    check(!q("run")!.hasAttribute("disabled") && statusKind() === "finished", `زر التشغيل أو الحالة بعد الانتهاء: ${statusKind()}`);
    // شريط الحالة يقول «انتهى التشغيل» أياً كان رمز الخروج (كما لكل خطأ تشغيل)؛ الرمز 3 تحقق منه exitKind أعلاه
    // رسالة بلا موضع: لا رابط وهمي في الطرفية
    check(![...document.querySelectorAll<HTMLElement>(".tlink")].some((l) => l.dataset.file === "stack.me"), "رابط بلا موضع");
    await shot("p1-stack-overflow");
    const shown = q("run-status")!.textContent;
    await openFile("arabic.me");
    await runAndWaitStart();
    check((await waitExit()) === "ok", "التشغيل بعد تجاوز المكدس");
    check(/^مرحبا بالعالم$/m.test(terminal()), "ناتج التشغيل التالي");
    return `${seconds} ث حتى عودة الصدفة؛ الحالة «${shown}»`;
  }],

  ["ملف ليس UTF-8 (0.6.0): فتحه يعرض تشخيص المجمّع اللفظي بموضعه في قائمة المشاكل، لا إشعار فشل عام", async () => {
    await openFile("a.me");
    await waitProblems(0, 0, 15000);
    await hooks().explorer()!.reveal("encoding/broken.me");
    const file = await waitFor("صف broken.me", () => q("file-encoding/broken.me"));
    file.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const problem = await waitFor("تشخيص الترميز", () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')].find((r) => r.textContent!.includes("broken.me:1:1")), 15000);
    check(problem.textContent!.includes("UTF-8") && problem.textContent!.includes("0xff"), problem.textContent!);
    check(!q("notice"), `ishaar fail global: ${q("notice")?.textContent}`);
    check(headerText().includes("a.me"), `تغيّر الملف المعروض: ${headerText()}`);
    (problem.querySelector(".problem-main") as HTMLElement).click();
    const details = await waitFor("تفاصيل التشخيص", () => q("problem-details"));
    check(details.textContent!.includes("UTF-8 from your editor"), `التلميح: ${details.textContent}`);
    await shot("p2-not-utf8-open");
    await closeProblems();
    return problem.textContent!.slice(0, 90);
  }],

  // ------------------------------------------------------------ المجمّع 0.7.0

  ["0.7.0: أمثلة الأخطاء والتعداد والمخصصات بلا تشخيص، والتشغيل والبناء المستقل يطابقان الخرج المرجعي", async () => {
    const features = hooks().tables().info.features;
    if (!features.includes("enums") || !features.includes("error-handling") || !features.includes("allocators")) {
      return `tkhty: almjma no yaln enums werror-handling wallocators (${features.length} myza)`;
    }
    const notes: string[] = [];
    // الخرج كله ظاهراً: اللوحة مكبَّرة، والوضع «نهائي» (بلا --debug-mem الذي يلحق تقرير الذاكرة بالخرج)
    const before = await invoke<Settings>("get_settings");
    await invoke("set_settings", { settings: { ...before, run_profile: "final" } });
    await showTerminal();
    if (q("terminal-panel")?.getAttribute("data-maximized") !== "true") q("term-maximize")?.click();
    try {
    for (const name of ["errors_try_iferr", "enum", "allocators"]) {
      const file = `features070/${name}.me`;
      // آخر سطر في ملف الخرج المرجعي وصف لرمز الخروج (--- exit: 0 ---) لا خرج
      const expected = (await diskContent(`features070/${name}.out`)).trimEnd().split("\n").filter((l) => !/^--- exit: \d+ ---$/.test(l));
      await openFile(file);
      await waitProblems(0, 0, 20000);
      // التشغيل بالزر: الخرج في الطرفية سطراً سطراً كالملف المرجعي
      await runAndWaitStart();
      check((await waitExit(60000)) === "ok", `${name}: char khrwj runtime`);
      const ran = terminal();
      const missing = expected.filter((line) => !ran.includes(line));
      check(missing.length === 0, `${name}: أسطر غائبة عن التشغيل: ${JSON.stringify(missing.slice(0, 3))}`);
      if (name === "enum") await shot("q1-enum-run");
      // البناء المستقل (محسَّن افتراضياً) ثم تشغيل الناتج
      await click("build");
      const field = (await waitFor("نافذة البناء", () => q("build-output"))) as HTMLInputElement;
      const output = `features070/${name}_مبني`;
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
      if (name === "allocators") await shot("q2-allocators-built");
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
    await openFile("a.me");
    const original = editorText();
    // من «أخطاء محتملة» في الكتاب المرجعي (13-errors و12-enums)
    // قراءة العدد من النص: عدد(ن) حتى 0.11، وحلل(ن, عدد64) منذ 0.12
    const intName = commonTypes(hooks().tables()).int;
    const parse = hooks().tables().builtins.has("parse") ? `parse(n, ${intName})` : `${intName}(n)`;
    await setEditorText(`func half(n str) !${intName}:\n    return try ${parse} / 2\nx = half("8")\n`);
    await waitProblems(1, 0, 15000);
    await waitFor("تشخيص !ن", () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
    const misuse = editorDiagnostics().find((d) => d.severity === "error")!;
    const line = hooks().view()!.state.doc.lineAt(misuse.from);
    check(line.number === 3 && misuse.from - line.from === 4 && misuse.message.includes(`!${intName}`) && misuse.message.includes("iferr"), `!ن: ${line.number}:${misuse.from - line.from + 1} ${misuse.message}`);
    await openProblems();
    const row = await waitFor("صف المشكلة", () => document.querySelector<HTMLElement>('[data-testid="problem"]'));
    check(row.textContent!.includes("a.me:3:5"), row.textContent!);
    (row.querySelector(".problem-main") as HTMLElement).click();
    const details = await waitFor("تفاصيل", () => q("problem-details"));
    check(details.textContent!.includes("try"), `التلميح: ${details.textContent}`);
    await shot("q3-error-handling-diagnostic");
    await setEditorText("enum light:\n    red\n    green\na = light.red\nmatch a:\n    case light.red:\n        print(\"قف\")\n");
    await waitFor("تشخيص التعداد", () => editorDiagnostics().some((d) => d.severity === "error" && d.message.includes("green")), 15000);
    const enumError = editorDiagnostics().find((d) => d.severity === "error")!;
    const enumLine = hooks().view()!.state.doc.lineAt(enumError.from).number;
    await shot("q4-enum-missing-case");
    await closeProblems();
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    return `!n at 3:5; altadad missing2 in line ${enumLine}: ${enumError.message.slice(0, 60)}`;
  }],

  // ------------------------------------------------------------ المجمّع 0.8.0 (عقد الأدوات 2)

  ["0.8.0: معرّف الرسالة في قائمة المشاكل وفي تلميح المحرر، وزر ينسخه؛ ولا واجهة للمهجور", async () => {
    if (!hooks().tables().info.features.includes("message-ids")) return "تُخطّي: المجمّع لا يعلن message-ids";
    await openFile("a.me");
    const original = editorText();
    await setEditorText("print(not_defined)\n");
    await waitProblems(1, 0, 15000);
    await waitFor("تشخيص في المحرر", () => editorDiagnostics().some((d) => d.severity === "error"), 8000);
    const mark = editorDiagnostics().find((d) => d.severity === "error")!;
    check(/^\[semantic error E\d{4}\] /.test(mark.message), `وسم التلميح: ${mark.message}`);
    await openProblems();
    const row = await waitFor("صف المشكلة", () => document.querySelector<HTMLElement>('[data-testid="problem"]'));
    const id = row.getAttribute("data-id") ?? "";
    check(/^E\d{4}$/.test(id) && row.querySelector('[data-testid="problem-id"]')?.textContent === id, `defined in row2: ${row.textContent}`);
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
      check(err.includes("The editor opens only"), `${bad}: ${err || "فُتح"}`);
    }
    check((await opened()).trim().endsWith(want), `فُتح رابط مرفوض: ${await opened()}`);
    check(!document.querySelector('[data-testid="problems-deprecated"]') && !document.body.textContent!.includes("deprecated syntax"), "واجهة المهجور ما زالت");
    await shot("s1-message-id");
    await closeProblems();
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
    return `${id} nskh ila alhafza, and«shrh» tlb ${want.slice(4)}`;
  }],

  // ------------------------------------------------------------ البحث والاستبدال والاختصارات

  ["اختصارات 1: Ctrl+F لوحة بحث، وEnter ينتقل بين المطابقات، وEscape يغلقها", async () => {
    await openFile("a.me");
    shortcutOriginal = editorText();
    await setEditorText(SHORTCUT_SAMPLE);
    const view = hooks().view()!;
    // المؤشر بعد المطابقة الأولى: Enter ينتقل إلى الثانية ثم الثالثة، وShift+Enter يعود
    view.dispatch({ selection: { anchor: SHORTCUT_SAMPLE.indexOf("x") + 1 } });
    view.focus();
    await editorKey("f", { ctrlKey: true });
    const panel = await waitFor("لوحة البحث", () => document.querySelector<HTMLElement>(".cm-search"), 3000);
    const field = panel.querySelector<HTMLInputElement>("input[main-field]")!;
    check(document.activeElement === field, "المؤشر ليس في حقل البحث");
    check(field.placeholder === "Find" && panel.querySelector<HTMLInputElement>("input[name=replace]")!.placeholder === "Replace", "عبارات الحقول");
    for (const label of ["next", "previous", "all", "replace all", "match case", "regexp", "by word"]) {
      check(panel.textContent!.includes(label), `«${label}» not2 in board: ${panel.textContent}`);
    }
    await shot("k1-search-panel");
    setSearchField(field, "x");
    const first = SHORTCUT_SAMPLE.indexOf("x");
    const second = SHORTCUT_SAMPLE.indexOf("x", first + 1);
    const third = SHORTCUT_SAMPLE.indexOf("x", second + 1);
    await fieldKey(field, "Enter");
    check(view.state.selection.main.from === second, `Enter: ${view.state.selection.main.from} لا ${second}`);
    await fieldKey(field, "Enter");
    check(view.state.selection.main.from === third, `Enter الثاني: ${view.state.selection.main.from} لا ${third}`);
    await fieldKey(field, "Enter", { shiftKey: true });
    check(view.state.selection.main.from === second, `Shift+Enter: ${view.state.selection.main.from} لا ${second}`);
    await fieldKey(field, "Escape");
    await waitFor("إغلاق لوحة البحث", () => !document.querySelector(".cm-search"), 3000);
    return `«x»: ${second} ثم ${third} ثم ${second}`;
  }],

  ["اختصارات 2: Ctrl+H يفتح البحث والمؤشر في حقل الاستبدال، و«استبدل الكل»، وCtrl+Z وCtrl+Y", async () => {
    const view = hooks().view()!;
    view.focus();
    await editorKey("h", { ctrlKey: true });
    const panel = await waitFor("لوحة البحث", () => document.querySelector<HTMLElement>(".cm-search"), 3000);
    const replace = panel.querySelector<HTMLInputElement>("input[name=replace]")!;
    check(document.activeElement === replace, `ptr in ${(document.activeElement as HTMLInputElement)?.name ?? document.activeElement?.tagName}`);
    setSearchField(panel.querySelector<HTMLInputElement>("input[main-field]")!, "x");
    setSearchField(replace, "value");
    panel.querySelector<HTMLButtonElement>("button[name=replaceAll]")!.click();
    await sleep(100);
    const replaced = SHORTCUT_SAMPLE.split("x").join("value");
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
    return `${SHORTCUT_SAMPLE.split("x").length - 1} astbdalat in tadyl one`;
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
    for (let i = 0; i < 40 && (await diskContent("a.me")) !== shortcutOriginal; i++) await sleep(100);
    check((await diskContent("a.me")) === shortcutOriginal, "Ctrl+S لم يحفظ");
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
    await waitFor("إغلاق التبويب", () => !q("tab-a.me"), 3000);
    check(!q("close-tab-modal"), "سؤال عند إغلاق ملف محفوظ");
    // F1
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "F1", code: "F1", bubbles: true, cancelable: true }));
    const modal = await waitFor("نافذة الاختصارات", () => q("shortcuts-modal"), 3000);
    const rows = modal.querySelectorAll('[data-testid="shortcut"]').length;
    const total = SHORTCUTS.reduce((n, g) => n + g.items.length, 0);
    check(rows === total, `صفوف ${rows} من ${total}`);
    for (const k of ["Ctrl+F", "Ctrl+H", "Ctrl+S", "Ctrl+W", "Ctrl+`", "Ctrl+/", "F1"]) check(modal.textContent!.includes(k), `${k} not2 in alnafdha`);
    await shot("k3-shortcuts");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق نافذة الاختصارات", () => !q("shortcuts-modal"), 3000);
    q("shortcuts")!.click();
    await waitFor("الزر يفتح النافذة", () => q("shortcuts-modal"), 3000);
    q("shortcuts-close")!.click();
    await waitFor("إغلاق", () => !q("shortcuts-modal"), 3000);
    return `${total} akhtsara in alnafdha`;
  }],

  ["الانتقال إلى التعريف: F12 على استدعاء يحدّد اسم الدالة في سطرها، وCtrl+نقر على متغير محلي يصل إلى أول إسناد له في دالته", async () => {
    await openFile("a.me");
    const original = editorText();
    const int = commonTypes(hooks().tables()).int ?? "i64";
    const program = [
      `func twice(x ${int}) ${int}:`,
      "    result = x * 2",
      "    return result",
      "result = 5",
      ...Array.from({ length: 60 }, (_, i) => `// filler line ${i + 1}, so the view has to scroll`),
      "print(twice(result))",
      "",
    ].join("\n");
    await setEditorText(program);
    const view = hooks().view()!;
    const selected = () => {
      const { from, to } = view.state.selection.main;
      return [view.state.doc.lineAt(from).number, view.state.sliceDoc(from, to)];
    };
    // F12 على «ضعف» في آخر سطر: يحدّد «ضعف» في السطر 1 ويمرّر إليه
    view.dispatch({ selection: { anchor: program.lastIndexOf("twice") + 1 } });
    view.focus();
    await editorKey("F12");
    check(JSON.stringify(selected()) === JSON.stringify([1, "twice"]), `F12: ${JSON.stringify(selected())}`);
    await sleep(150);
    check(view.visibleRanges[0].from === 0, `السطر 1 ليس ظاهراً: ${view.visibleRanges[0].from}`);
    // F12 على «ناتج» في آخر سطر: متغير الملف (السطر 4)، لا المحلي في ضعف
    view.dispatch({ selection: { anchor: program.lastIndexOf("result") + 1 } });
    await editorKey("F12");
    check(JSON.stringify(selected()) === JSON.stringify([4, "result"]), `F12 على ناتج: ${JSON.stringify(selected())}`);
    // Ctrl+نقر على «ناتج» في «ارجع ناتج»: المحلي (السطر 2)
    const at = program.indexOf("result", program.indexOf("return")) + 2;
    view.dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(at, { y: "center" }) });
    await sleep(150);
    const box = view.coordsAtPos(at)!;
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", {
      clientX: (box.left + box.right) / 2, clientY: (box.top + box.bottom) / 2, button: 0, ctrlKey: true, bubbles: true, cancelable: true,
    }));
    await sleep(120);
    check(JSON.stringify(selected()) === JSON.stringify([2, "result"]), `Ctrl+نقر: ${JSON.stringify(selected())}`);
    check(view.state.selection.ranges.length === 1, `مؤشرات: ${view.state.selection.ranges.length}`);
    await shot("def-ctrl-click");
    // اسم في تعليق: F12 لا يحرّك المؤشر
    const inComment = program.indexOf("filler") + 1;
    view.dispatch({ selection: { anchor: inComment } });
    await editorKey("F12");
    check(view.state.selection.main.head === inComment && view.state.selection.main.empty, "F12 in talyq move ptr");
    // المحتوى الأصلي يعود ويُحفظ، ويُغلق التبويب كما كان
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && (await diskContent("a.me")) !== original; i++) await sleep(100);
    check((await diskContent("a.me")) === original, "Ctrl+S لم يحفظ الأصل");
    await waitFor("لا تعديل غير محفوظ", () => (q("save") as HTMLButtonElement | null)?.disabled, 3000);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("إغلاق التبويب", () => !q("tab-a.me"), 3000);
    return "F12 ← line 1 thm 4, wCtrl+nqr ← 2, wla antqal from talyq";
  }],

  // ------------------------------------------------------------ ميم 0.10.0: أخطاء التشغيل، والتشغيل السريع، وفتح الملفات

  ["0.10.0: خطأ التشغيل E0429 في قائمة المشاكل بموضعي الإنشاء والتحرير ظاهرين في الصف، ويفتح كلٌّ سطره", async () => {
    const supported = (await invoke<{ options: { flag: string }[] }>("compiler_options")).options.map((o) => o.flag);
    if (!supported.includes("--release")) return "تُخطّي: المجمّع بلا --release (قبل 0.10.0)";
    await newFile("كاشف/بعد_التحرير.me");
    await setEditorText(USE_AFTER_FREE);
    // --check لا يبلّغه (لا تنفيذ في الفحص): القائمة فارغة قبل التشغيل
    await waitProblems(0, 0, 15000);
    await runAndWaitStart();
    const kind = await waitExit();
    check(/\[runtime error E0429\]/.test(terminal()), `الطرفية: ${terminal().slice(-300)}`);
    const row = await waitFor("صف E0429", () => document.querySelector<HTMLElement>('[data-testid="problem"][data-id="E0429"]'), 8000);
    const places = [...row.querySelectorAll<HTMLElement>('[data-testid="problem-runtime-related"] .problem-place')];
    check(places.length === 2, `places in row2: ${places.length}`);
    check(places[0].textContent!.replace(/\s+/g, " ").includes("made at line 2"), places[0].textContent!);
    check(places[1].textContent!.replace(/\s+/g, " ").includes("freed at line 4"), places[1].textContent!);
    check(row.querySelector('[data-testid="problem-id"]')?.textContent === "E0429", "المعرّف");
    // عدّاد شريط الحالة يحسب خطأ التشغيل كما تعرضه القائمة (لا «✓ لا أخطاء» والقائمة فيها خطأ)
    await waitFor("العدّاد يحسب خطأ التشغيل", () => problemsCount()?.[0] === 1, 3000).catch(() => {
      throw new Error(`العدّاد: ${problemsCount()} «${q("problems")?.textContent}»`);
    });
    check(!q("problems")!.textContent!.includes("No errors"), `العدّاد: ${q("problems")!.textContent}`);
    await shot("r1-runtime-e0429-problems");
    places[1].click();
    await waitFor("الانتقال إلى سطر التحرير", () => cursorLineCol()[0] === 4, 3000);
    places[0].click();
    await waitFor("الانتقال إلى سطر الإنشاء", () => cursorLineCol()[0] === 2, 3000);
    // والسطران معلَّمان في المحرر نفسه (علامة على السطر كله)
    const marked = editorDiagnostics().filter((d) => d.severity === "info").map((d) => hooks().view()!.state.doc.lineAt(d.from).number);
    check(marked.includes(2) && marked.includes(4), `marks in freed: ${marked}`);
    return `char exit: ${kind}`;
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
    check(!document.querySelector('[data-testid="problem"][data-id="E0429"]'), "error runtime old left in list");
    await shot("r2-fast-run");
    (q("fast-run-toggle") as HTMLInputElement).click();
    await waitFor("إلغاء الخيار", () => hooks().settings()?.run_flags?.["--release"] === false, 3000);
    await setEditorText("print(1)\n");
    await click("save");
    // تعديل الملف يسقط أخطاء التشغيل القديمة: العدّاد يعود إلى الفحص وحده
    await waitProblems(0, 0, 15000);
    return "--release in alamr, wla E0429";
  }],

  ["فتح الملفات: تشغيل ثانٍ للمحرر بملف يفتحه في النافذة نفسها (مثيل واحد)، وملف ليس .me يُرفض بتنبيه", async () => {
    const project = hooks().settings()!.project_dir!;
    await invoke("save_file", { name: "مفتوح/من الخارج.me", content: "print(\"فُتح\")\n", expectedStamp: null, force: false });
    const code = await invoke<number | null>("e2e_launch_second", { paths: [`${project}/مفتوح/من الخارج.me`] });
    check(code === 0, `char khrwj runtime second: ${code}`);
    await waitFor("فتح الملف في النافذة نفسها", () => headerText().includes("من الخارج.me") && editorText().includes("فُتح"), 8000);
    check(q("tab-مفتوح/من الخارج.me"), "لا تبويب للملف");
    // وملف ليس .me يُرفض بتنبيه، والمحرر يبقى على ملفه
    const second = await invoke<number | null>("e2e_launch_second", { paths: [`${project}/ملاحظات.txt`] });
    check(second === 0, `char khrwj runtime second: ${second}`);
    await waitFor("تنبيه «ليس ملف ميم»", () => q("notice")?.textContent?.includes("Not a Meem file"), 8000);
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
    const item = await waitFor("Cairo in rkhs almkwnat", () => q("component-Cairo (font)"), 8000);
    check(item.textContent!.includes("OFL-1.1"), item.textContent!);
    item.click();
    const text = await waitFor("str alrkhsa", () => q("about-component-license")?.textContent, 3000);
    check(text.includes("SIL Open Font License") && text.includes("Cairo Project Authors"), text.slice(0, 200));
    await shot("f1-about-cairo-license");
    // ورخصة ميم بنصها العربي من الحزمة المضمَّنة (LICENSE)، منذ 0.9.1
    const meemLicense = q("about-meem-license")?.textContent ?? "";
    const bundled = (await invoke<{ license: string | null }>("about_info")).license;
    if (bundled) check(meemLicense === bundled && meemLicense.startsWith("This file is an English translation of the Meem License"), `str rkhsa mym in «convert»: ${meemLicense.slice(0, 80)}`);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("ighlaq «convert»", () => !q("about-modal"), 3000);
    await click("settings");
    const hint = await waitFor("ذكر الخط في الإعدادات", () => q("settings-ui-font"), 3000);
    check(hint.textContent!.includes("Cairo") && hint.textContent!.includes("Open Font License"), hint.textContent!);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor("إغلاق الإعدادات", () => !q("settings-modal"), 3000);
    return `${font!.replace(/^.*\//, "")}، ${resources.length} مورداً كلها محلية`;
  }],

  ["مدخل ليس UTF-8 (0.6.0): نصف زوج بديل في المحرر لا يُسقط المحرر، والفحص يعمل بعده", async () => {
    await openFile("a.me");
    const original = editorText();
    // سلسلة JavaScript فيها نصف زوج بديل وحيد: لا تُرمَّز UTF-8 سليماً (أقرب ما يصل من المحرر إلى مدخل ليس UTF-8)
    await setEditorText('print("\uD800")\n');
    await sleep(2500);
    check(hooks().view() && editorText().includes("\uD800"), "المحرر سقط أو غيّر النص");
    check(!q("notice") || !/panic|ذعر/i.test(q("notice")!.textContent!), `إشعار: ${q("notice")?.textContent}`);
    // الفحص ما زال يعمل: خطأ عادي يظهر بموضعه
    await setEditorText("print(not_defined)\n");
    await waitProblems(1, 0, 15000);
    await setEditorText(original);
    await waitProblems(0, 0, 15000);
  }],

  ["تخطيط عربي حقيقي (setxkbmap ara على الخادم الافتراضي): الحرف لا يتكرر في المحرر ولا في الطرفية", async () => {
    // المفاتيح الفيزيائية s g h l ثم مسافة ثم l v p f h: بالتخطيط العربي «سلام مرحبا»
    const typed = "sghl lvpfh";
    const expected = "سلام مرحبا";
    await openFile("a.me");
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
    check(q("dir-multi") && q("file-a.me"), "عناصر الجذر ناقصة");
    check(q("file-step2_test.me")!.textContent!.includes("⌨"), "لا شارة لملف الإدخال");
    return rows.map((r) => r.getAttribute("data-testid")!.replace(/^(dir|file)-/, "")).join(" | ");
  }],

  ...bundleTests,

  ...languageTests,

  ["اسم الملف الجديد (في الشجرة): رفض المسارات و.. و- والرموز، ومنع الاسم الموجود", async () => {
    q("file-tree")!.click();
    await click("new-file");
    const input = await waitFor("حقل التسمية", () => q("tree-input") as HTMLInputElement | null);
    check(input.value === ".me", `القيمة الابتدائية: ${input.value}`);
    for (const bad of ["../x.me", "/س.me", "مجلد/س.me", "-س.me", "س:ص.me", "س*.me", "..", " س.me", "س.me.", "warning.me"]) {
      await typeInto("tree-input", bad);
      check(q("tree-input-error"), `قُبل الاسم ${bad}`);
      q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await sleep(60);
      check(q("tree-input"), `Enter أنشأ ${bad}`);
    }
    check(q("tree-input-error")!.textContent!.includes("already has an item"), "لا رسالة عن الاسم الموجود");
    q("tree-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor("إلغاء الإنشاء", () => !q("tree-input") && !q("tree-draft"));
    await openFile("a.me");
    for (const [command, args] of [
      ["tree_create", { path: "../خارج.me", dir: false }], ["tree_create", { path: "-س.me", dir: false }],
      ["tree_create", { path: "a.me", dir: false }], ["tree_rename", { from: "a.me", to: "../a.me" }],
      ["tree_rename", { from: "a.me", to: "b.me" }], ["tree_copy", { from: "a.me", toDir: ".." }],
      ["tree_delete", { paths: ["../proj"] }], ["tree_delete", { paths: [""] }], ["tree_list", { dir: "..", hidden: true }],
      ["read_file", { name: "../cfg/settings.json" }],
    ] as [string, Record<string, unknown>][]) {
      const refused = await invoke(command, args).then(() => false, () => true);
      check(refused, `الخلفية قبلت ${command} ${JSON.stringify(args)}`);
    }
    for (const bad of ["../x.me", "-س.me", "/tmp/س.me", "ا/../../b.me"]) {
      const refused = await invoke("save_file", { name: bad, content: "x", expectedStamp: null, force: true })
        .then(() => false, () => true);
      check(refused, `الخلفية قبلت الاسم ${bad}`);
    }
  }],

  ["تعديل خارجي ثم «تشغيل»: تحذير بلا كتابة، ثم إلغاء / إعادة تحميل / استبدال", async () => {
    await openFile("external.me");
    await setEditorText('print("من المحرر")\n');
    await waitExternalEdit("external.me", "external edit 1");
    await click("run");
    await waitFor("نافذة التعارض", () => q("conflict-modal"));
    check(statusKind() !== "running", "بدأ التشغيل رغم التعارض");
    check((await diskContent("external.me")).includes("external edit 1"), "كُتب فوق التعديل الخارجي");
    await click("conflict-cancel");
    check((await diskContent("external.me")).includes("external edit 1"), "الإلغاء كتب على القرص");
    check(editorText().includes("من المحرر"), "الإلغاء غيّر المحرر");

    await click("run");
    await click("conflict-reload");
    await waitFor("إعادة التحميل", () => editorText().includes("external edit 1"));
    check(!headerText().includes("unsaved"), "بقي غير محفوظ بعد إعادة التحميل");

    await setEditorText('print("من المحرر 2")\n');
    await waitExternalEdit("external.me", "external edit 2");
    await click("run");
    await click("conflict-overwrite");
    await waitFor("بدء التشغيل بعد الاستبدال", () => statusKind() === "running" || terminal().includes("من المحرر 2"));
    check((await waitExit()) === "ok", "لم ينجح التشغيل بعد الاستبدال");
    check(terminal().includes("من المحرر 2"), "لم يُشغَّل محتوى المحرر");
    check((await diskContent("external.me")).includes("من المحرر 2"), "لم يُكتب محتوى المحرر بعد الموافقة");

    // تعديل خارجي والملف بلا تعديلات في المحرر: المراقبة تعيد تحميله وحدها، فلا يُشغَّل غير المعروض
    await waitExternalEdit("external.me", "external edit 3");
    await waitFor("إعادة التحميل التلقائية", () => editorText().includes("external edit 3"), 5000);
    check(!headerText().includes("unsaved") && !q("conflict-modal"), "الملف النظيف لم يُحمَّل بهدوء");
    await click("run");
    await waitFor("بدء تشغيل النسخة المحمَّلة", () => statusKind() === "running" || terminal().includes("external edit 3"));
    check((await waitExit()) === "ok" && terminal().includes("external edit 3") && !q("conflict-modal"), "تشغيل النسخة المحمَّلة");
  }],

  ["إصلاح الصيغة القديمة: تعديل واحد في المحرر، القرص لا يُمسّ، و Ctrl+Z يتراجع", async () => {
    await openFile("old.me");
    const before = editorText();
    const disk = await diskContent("old.me");
    // الصيغ القديمة: أخطاء منذ 0.8.0 (تلميحها يذكر --fix)، وتحذيرات قبله
    await waitFor("تشخيصات الصيغة القديمة", () => ((problemsCount()?.[0] ?? 0) + (problemsCount()?.[1] ?? 0)) > 0, 8000);
    await waitFor("إبراز زر الإصلاح", () => q("fix")!.className.includes("btn-fix"), 5000);
    await sleep(800);          // كي لا تُدمج خطوة الإصلاح مع ما قبلها في سجل التراجع
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    const fixed = editorText();
    await waitFor("علامة «غير محفوظ» بعد الإصلاح", () => headerText().includes("unsaved"), 3000);
    check((await diskContent("old.me")) === disk, "الإصلاح كتب على الملف");
    const names = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(names.filter((n) => n.startsWith("old")).join() === "old.me", `fs fresh2 in project: ${names}`);
    await waitProblems(0, 0, 8000);
    check(infoText().includes("The fix was applied") && infoText().includes("Ctrl+Z"), "تقرير الإصلاح غير معروض");
    await shot("fix");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === before, "تراجع واحد لم يُعد النص كله");
    await waitFor("زوال «غير محفوظ» بعد التراجع", () => !headerText().includes("unsaved"), 3000);
    // ملف بلا صيغ قديمة: لا تغيير، والتقرير يقول ذلك
    await openFile("b.me");
    const clean = editorText();
    await click("fix");
    await waitFor("تقرير بلا إصلاح", () => infoText().includes("Nothing changed"), 10000);
    check(editorText() === clean, "تغيّر ملف بلا صيغ قديمة");
    return `${before.split("\n").filter((l, i) => l !== fixed.split("\n")[i]).length} سطر أُصلح`;
  }],

  // ------------------------------------------------------------ الوحدات والملفات المتعددة (multi/)

  ["multi: الاستيراد واسم الوحدة والكلمات السياقية تُلوَّن في مواضعها فقط", async () => {
    await openFile("multi/12_structs.me");
    let all = tokens();
    const has = (text: string, kind: string) => all.some(([t, k]) => t === text && k === kind);
    check(has("import", "langKeyword") && has("shape1", "langModule") && has("shape2", "langModule"), "سطر الاستيراد أو اسم الوحدة");
    check(has("point", "langType") && has("point", "langCall"), "adw module: kind in pos type wdala at alinshaa");
    const doc = hooks().view()!.state.doc.toString();
    const moduleColor = await colorAt(doc.indexOf("shape1.point(1"));
    const variableColor = await colorAt(doc.indexOf("a = shape1"));
    const typeColor = await colorAt(doc.indexOf("shape2.point =") + 7);
    check(new Set([moduleColor, variableColor, typeColor]).size === 3, `لون الوحدة غير مميَّز: ${moduleColor} ${variableColor} ${typeColor}`);
    await shot("modules-highlight");
    await openFile("multi/secrets.me");
    all = tokens();
    const kindsOf = (text: string) => [...new Set(all.filter(([t]) => t === text).map(([, k]) => k))].sort().join();
    // سياقية (حتى 0.10): مفتاحية قبل التعريف واسم في غيره؛ ومنذ 0.11 محجوزة: مفتاحية حيث وردت
    const privateContextual = hooks().tables().keywords.get("private")?.contextual;
    check(kindsOf("private") === (privateContextual ? "langKeyword,langVariable" : "langKeyword"), `private: ${kindsOf("private")}`);
    await openFile("multi/9_folder_sub.me");
    all = tokens();
    check(all.some(([t, k]) => t === "as" && k === "langKeyword") && all.some(([t, k]) => t === "h" && k === "langModule"), "as walasm fallback");
    check(!all.some(([, k]) => k === "langInvalid"), "رموز غير صالحة في ملف سليم");
  }],

  ["multi: ملفات القبول كلها تُفحص عبر المحرر، وكل تشخيص يُربط بملف موجود", async () => {
    const files = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    const mains = files.filter((n) => /^multi\/\d/.test(n));
    check(mains.length >= 11, `fs alqbwl in project: ${mains.length}`);
    for (const main of mains) {
      const content = await diskContent(main);
      const result = await invoke<{ summary: { errors: number; warnings: number }; diagnostics: CompilerDiagnostic[] }>(
        "check_code", { name: main, content, others: [] });
      const problems = buildProblems(main, result.diagnostics, import.meta.env.VITE_E2E_PROJECT as string);
      for (const p of problems) {
        // (ملف خارج المشروع — وحدة قياسية — يُعرض باسمه ولا يُفتح: label يبدأ بـ <stdlib>/)
        const external = (label: string) => label.startsWith("<");
        check((p.file && files.includes(p.file)) || external(p.label), `${main}: tshkhys in file not2 in project: ${p.label}`);
        for (const r of p.related) check((r.file && files.includes(r.file)) || external(r.label), `${main}: pos mrtbt in file not2 in project: ${r.label}`);
      }
      // السكربت الخارجي يقارن هذه الأعداد بما يعطيه المجمّع مباشرة على الملفات الأصلية
      await report(`MULTI ${main.slice("multi/".length)} ${result.summary.errors} ${result.summary.warnings} ${[...new Set(problems.map((p) => p.file).filter(Boolean))].sort().join(",")}`);
    }
    return `${mains.length} ملف قبول`;
  }],

  ["multi: خطأ داخل مكتبة يظهر عند الاستدعاء، وقائمة المشاكل تفتح سطر المكتبة", async () => {
    await openFile("multi/14_error_in_stdlib.me");
    await waitProblems(2, 0, 8000);
    let diags = await waitFor("علامات الملف الرئيسي", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 3000);
    check(diags.map((d) => d.text).join() === "first_zayd_wahd,deep" && diags.every((d) => d.severity === "error"), JSON.stringify(diags));
    check(diags.every((d) => d.message.includes("in generic.me, line 3")), "ملاحظة سطر المكتبة غير معروضة مع الخطأ");
    await openProblems();
    const rows = await waitFor("list almshakl", () => {
      const r = [...document.querySelectorAll('[data-testid="problem"]')];
      return r.length === 2 ? r : null;
    });
    check(rows.every((r) => r.getAttribute("data-file") === "multi/14_error_in_stdlib.me" && r.textContent!.includes("14_error_in_stdlib.me")), "اسم الملف غير معروض في قائمة المشاكل");
    // الصف سطر واحد؛ المواضع المرتبطة في تفاصيله التي تظهر عند النقر
    check(!q("problem-details") && document.querySelectorAll('[data-testid="problem-related"]').length === 0, "التفاصيل ظاهرة قبل النقر");
    (rows[0].querySelector(".problem-main") as HTMLElement).click();
    await waitFor("تفاصيل المشكلة", () => q("problem-details"));
    const related = [...document.querySelectorAll<HTMLElement>('[data-testid="problem-related"]')];
    check(related.length === 1 && related.every((r) => r.getAttribute("data-file") === "multi/generic.me" && r.getAttribute("data-line") === "3"), "الموضع المرتبط في المكتبة غير معروض");
    await shot("problems-panel");
    related[0].click();
    await waitFor("فتح المكتبة", () => headerText().includes("multi/generic.me") && hooks().view());
    await waitFor("المؤشر عند سطر المكتبة", () => cursorLineCol()[0] === 3, 3000);
    // في المكتبة: ملاحظة على السطر الذي سبّب الخطأ، وقائمة المشاكل ما زالت تعرض خطأي البرنامج
    diags = await waitFor("علامات المكتبة", () => (editorDiagnostics().length === 2 ? editorDiagnostics() : null), 8000);
    check(diags.every((d) => d.severity === "info" && d.text === "return q[0] + 1" && d.message.includes("14_error_in_stdlib.me:")), JSON.stringify(diags));
    await waitProblems(2, 0, 8000);
    await shot("library-note");
    // والعودة من القائمة إلى موضع الاستدعاء
    (document.querySelector('[data-testid="problem"] .problem-main') as HTMLElement).click();
    await waitFor("العودة للرئيسي", () => headerText().includes("14_error_in_stdlib.me") && hooks().view());
    await waitFor("المؤشر عند الاستدعاء", () => cursorLineCol().join(":") === "4:7", 3000);

    // خطأ في الملف المستورد نفسه: يظهر عند سطر الاستيراد في الرئيسي، وفي ملفه
    await openFile("multi/6_library_bad.me");
    await waitProblems(1, 0, 8000);
    diags = await waitFor("علامة سطر الاستيراد", () => (editorDiagnostics().length === 1 ? editorDiagnostics() : null), 3000);
    check(diags[0].severity === "error" && diags[0].text === "import library_bad" && diags[0].message.includes("library_bad.me:5"), JSON.stringify(diags));
    (document.querySelector('[data-testid="problem"] .problem-main') as HTMLElement).click();
    await waitFor("فتح الملف المستورد", () => headerText().includes("multi/library_bad.me") && hooks().view());
    await waitFor("المؤشر عند الجملة التنفيذية", () => cursorLineCol()[0] === 5, 3000);
    diags = await waitFor("علامة الملف المستورد", () => (editorDiagnostics().length === 1 ? editorDiagnostics() : null), 8000);
    check(diags[0].severity === "error" && diags[0].message.includes("a program, not a library"), JSON.stringify(diags));
    await closeProblems();
    await waitFor("إخفاء القائمة", () => !q("problems-panel"));
  }],

  ["multi: استيراد ملف مفتوح معدّل غير محفوظ يُرى في الفحص، والقرص لا يُمسّ", async () => {
    await openFile("multi/library.me");
    const library = editorText();
    const libraryDisk = await diskContent("multi/library.me");
    const intType = commonTypes(hooks().tables()).int;
    await setEditorText(library + `\nfunc not_saved_yet(x ${intType}) ${intType}:\n    return x * 2\n`);
    await openFile("multi/1_main.me");
    const main = editorText();
    await waitProblems(0, 0, 8000);
    await setEditorText(main + "print(not_saved_yet(4), \" \", library.not_saved_yet(1))\n");
    await sleep(1600);
    await waitProblems(0, 0, 8000);
    check((await diskContent("multi/library.me")) === libraryDisk, "الفحص كتب المكتبة على القرص");
    // الإكمال يرى العضو غير المحفوظ أيضاً
    cursorToEnd();
    await typeText("x = library.");
    const labels = await completionLabels();
    check(labels.includes("not_saved_yet") && labels.includes("square"), `أعضاء الوحدة: ${labels}`);
    // التراجع عن تعديل المكتبة: يظهر الخطأ في الرئيسي
    await openFile("multi/library.me");
    await setEditorText(library);
    await openFile("multi/1_main.me");
    await setEditorText(main + "print(not_saved_yet(4))\n");
    await waitFor("error fn alty zalt", () => (problemsCount()?.[0] ?? 0) >= 1, 8000);
    await setEditorText(main);
    await waitProblems(0, 0, 8000);
  }],

  ["multi: الإكمال بعد «وحدة.» وبعد «استورد» والنوع المؤهَّل", async () => {
    await openFile("multi/1_main.me");
    const main = editorText();
    await setEditorText("import secrets\nx = secrets.");
    cursorToEnd();
    let labels = await completionLabels();
    check(labels.includes("public") && labels.includes("public_limit"), `أعضاء اسرار: ${labels}`);
    for (const hidden of ["helper", "secret_limit", "inner"]) check(!labels.includes(hidden), `adw private in alikmal: ${hidden}`);
    await shot("module-members");
    await setEditorText("import shape1\nimport shape2\nb shape2.");
    cursorToEnd();
    labels = await completionLabels();
    check(labels.join() === "point", `النوع المؤهَّل: ${labels}`);
    await setEditorText("import ");
    cursorToEnd();
    labels = await completionLabels();
    // من --list-modules: القياسية، وما بجوار الملف، ومكتبات/ المشروع
    for (const name of ["math", "library", "secrets", "shared"]) check(labels.includes(name), `missing after import: ${name} (${labels})`);
    check(!labels.includes("print") && !labels.includes("func"), `not modules after import: ${labels}`);
    await setEditorText(main);
  }],

  ["multi: F12 على «اسرار.علنية» وعلى «علنية» غير المؤهَّلة يفتح ملف الوحدة ويحدّد الدالة، والمكتبة القياسية تُفتح للقراءة فقط", async () => {
    await openFile("multi/1_main.me");
    const main = editorText();
    const program = "import secrets\nimport math\nx = secrets.public(2)\ny = public(3) + public_limit\nprint(x + y, math.sqrt(4.0))\n";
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
      ["secrets.public", program.indexOf("public") + 1, [7, "public"]],
      ["public", program.indexOf("public", program.indexOf("y =")) + 1, [7, "public"]],
      ["public_limit", program.indexOf("public_limit") + 1, [1, "public_limit"]],
    ] as const) {
      await openFile("multi/1_main.me");
      check(editorText() === program, "تعديل الملف الرئيسي غير المحفوظ ضاع بتبديل التبويب");
      await f12At(pos);
      await waitFor(`فتح secrets.me من ${what}`, () => headerText().includes("multi/secrets.me") && hooks().view()?.state.doc.toString().includes("func public"), 10000);
      await waitFor(`تحديد ${want[1]}`, () => selected() === JSON.stringify(want), 3000).catch(() => {
        throw new Error(`${what}: التحديد ${selected()} لا ${JSON.stringify(want)}`);
      });
      results.push(`${what} ← ${want[0]}`);
    }
    await shot("def-module");
    // رياضيات.جذر في المكتبة القياسية: تبويب للقراءة فقط بشارته، والدالة محدَّدة، ولا تعديل ولا حفظ ولا إعادة تسمية
    await openFile("multi/1_main.me");
    await f12At(program.indexOf("sqrt") + 1);
    const tab = "<stdlib>/math.me";
    await waitFor("تبويب المكتبة القياسية", () => q(`tab-${tab}`)?.classList.contains("active") && q("readonly-badge"), 10000);
    check(Boolean(q(`tab-readonly-${tab}`)), "لا شارة «للقراءة فقط» في التبويب");
    check(q("readonly-bar")!.textContent!.includes("math.me"), `الشريط: ${q("readonly-bar")!.textContent}`);
    await waitFor("تحديد جذر", () => JSON.parse(selected())[1] === "sqrt", 3000).catch(() => {
      throw new Error(`althdyd in math.me: ${selected()}`);
    });
    const view = hooks().view()!;
    const stdlibText = view.state.doc.toString();
    check(view.state.readOnly, "المحرر ليس للقراءة فقط");
    check(stdlibText.includes("func sqrt"), "محتوى رياضيات.me");
    for (const [key, mods] of [["Delete", {}], ["Backspace", {}], ["/", { ctrlKey: true }]] as const) await editorKey(key, mods);
    check(view.state.doc.toString() === stdlibText, "تغيّر نص المكتبة القياسية");
    check((q("save") as HTMLButtonElement).disabled, "زر الحفظ مفعَّل");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("تنبيه «للقراءة فقط»", () => q("notice")?.textContent?.includes("read-only"), 3000);
    (q("notice")!.querySelector(".terminal-close") as HTMLButtonElement | null)?.click();
    await editorKey("F2");
    const renamePanel = await waitFor("لوحة F2", () => document.querySelector<HTMLElement>('[data-testid="rename-panel"]'), 3000);
    check(!renamePanel.querySelector("input") && /read-only/.test(renamePanel.textContent ?? ""), `لوحة F2: ${renamePanel.textContent}`);
    (renamePanel.querySelector("button[name=close]") as HTMLButtonElement).click();
    check(!(await invoke<{ name: string }[]>("list_files")).some((f) => f.name.includes("math")), "ملف المكتبة صار في المشروع");
    await shot("stdlib-readonly");
    results.push("math.sqrt ← tbwyb llqraaa fqt");
    await click(`tab-close-${tab}`);
    await waitFor("إغلاق تبويب المكتبة", () => !q(`tab-${tab}`), 3000);
    await openFile("multi/1_main.me");
    await setEditorText(main);
    return results.join("، ");
  }],

  ["F2: إعادة تسمية متغير في الملف كله بتراجع واحد، والنص والتعليق كما هما، والاسم المستعمل يُرفض في اللوحة، والحقل من وسيطه المسمّى", async () => {
    await openFile("a.me");
    const original = editorText();
    const program = 'x = 1\ny = x + 2\nprint("س", x, y)  // س\n';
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
    check(document.activeElement === input && input.value === "x", `الحقل: ${input.value}، التركيز على ${document.activeElement?.tagName}`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "value");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor("إغلاق اللوحة بعد التسمية", () => !panel(), 3000);
    const renamed = 'value = 1\ny = value + 2\nprint("س", value, y)  // س\n';
    check(editorText() === renamed, `بعد F2: ${JSON.stringify(editorText())}`);
    await shot("rename-done");
    await editorKey("z", { ctrlKey: true });
    check(editorText() === program, `تراجع واحد: ${JSON.stringify(editorText())}`);
    // اسم مستعمل: سبب الرفض في اللوحة، والنص كما هو، وEscape يغلقها
    dom = await startAt(0);
    input = dom.querySelector<HTMLInputElement>("input[name=rename]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "y");
    (dom.querySelector("button[name=apply]") as HTMLButtonElement).click();
    await waitFor("cause alrfd", () => dom.querySelector('[data-testid="rename-message"]')?.textContent?.includes("already used"), 3000);
    check(editorText() === program, "تغيّر النص مع اسم مستعمل");
    await shot("rename-refused");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor("Escape يغلق اللوحة", () => !panel(), 3000);
    // دالة مدمجة: لا رمز يُعاد تسميته
    dom = await startAt(program.indexOf("print") + 1);
    check(!dom.querySelector("input") && /No symbol/.test(dom.textContent ?? ""), `board2 print: ${dom.textContent}`);
    (dom.querySelector("button[name=close]") as HTMLButtonElement).click();
    await waitFor("إغلاق", () => !panel(), 3000);
    // حقل: من الوسيط المسمّى، فيتغير في جسم الهيكل وبعد النقطة، لا المتغير بالاسم نفسه ولا النص
    const int = commonTypes(hooks().tables()).int ?? "i64";
    const fields = `struct point:\n    x ${int}\n    y ${int}\na = point(x=1, y=2)\nx = 5\nprint(a.x, x, "ا.س")\n`;
    await setEditorText(fields);
    dom = await startAt(fields.indexOf("x=1") + 1);
    input = dom.querySelector<HTMLInputElement>("input[name=rename]")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "x_axis");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor("إغلاق اللوحة بعد تسمية الحقل", () => !panel(), 3000);
    const fieldsRenamed = `struct point:\n    x_axis ${int}\n    y ${int}\na = point(x_axis=1, y=2)\nx = 5\nprint(a.x_axis, x, "ا.س")\n`;
    check(editorText() === fieldsRenamed, `بعد F2 على الحقل: ${JSON.stringify(editorText())}`);
    await shot("rename-field");
    // المحتوى الأصلي يعود ويُحفظ، ويُغلق التبويب
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS", ctrlKey: true, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && (await diskContent("a.me")) !== original; i++) await sleep(100);
    check((await diskContent("a.me")) === original, "Ctrl+S لم يحفظ الأصل");
    await waitFor("لا تعديل غير محفوظ", () => (q("save") as HTMLButtonElement | null)?.disabled, 3000);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("إغلاق التبويب", () => !q("tab-a.me"), 3000);
    return "x ← value في 3 مواضع، والنص والتعليق كما هما، وy مرفوض، والحقل x ← x_axis في 3 مواضع";
  }],

  ["multi: «إصلاح الصيغة القديمة» على ملف مستورَد يعمل على ذلك الملف", async () => {
    await openFile("multi/old.me");
    const before = editorText();
    const disk = await diskContent("multi/old.me");
    // الصيغ القديمة: أخطاء منذ 0.8.0، وتحذيرات قبله
    await waitFor("تشخيصات المكتبة القديمة", () => ((problemsCount()?.[0] ?? 0) + (problemsCount()?.[1] ?? 0)) >= 2, 8000);
    await sleep(800);
    await click("fix");
    await waitFor("تطبيق الإصلاح", () => editorText() !== before, 10000);
    const intType = commonTypes(hooks().tables()).int;
    check(editorText().includes(`a ${intType} = 0`) && editorText().includes(`b ${intType} = 0`), `الناتج: ${editorText()}`);
    check((await diskContent("multi/old.me")) === disk, "الإصلاح كتب على ملف المكتبة");
    const names = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(names.filter((n) => n.startsWith("multi/old")).join() === "multi/old.me", `ملفات جديدة: ${names.filter((n) => n.startsWith("multi/old"))}`);
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === before, "تراجع واحد لم يُعد نص المكتبة");
    // ملف يستورد غيره بمسار نسبي: الإصلاح يجد ما يستورده (يعمل في نسخة فيها المشروع كله)
    await openFile("multi/tools/geometry.me");
    await waitProblems(0, 0, 8000);
    const nested = editorText();
    await click("fix");
    await waitFor("تقرير إصلاح ملف في مجلد فرعي", () => /geometry\.me: no old forms/.test(infoText()), 10000);
    check(editorText() === nested, "تغيّر ملف بلا صيغ قديمة");
  }],

  ...terminalTests,

  // ------------------------------------------------------------ زر التشغيل في الطرفية

  ["تشغيل: يحفظ الملف ثم يكتب الأمر في الطرفية النشطة", async () => {
    await openFile("arabic.me");
    const original = editorText();
    await setEditorText('print("مرحبا من زر التشغيل")\n');
    await waitFor("غير محفوظ", () => headerText().includes("unsaved"), 3000);
    const tabs = document.querySelectorAll('[data-testid="term-tab"]').length;
    await runAndWaitStart();
    const kind = await waitExit();
    check(kind === "ok", `الحالة ${kind}`);
    check((await diskContent("arabic.me")).includes("مرحبا من زر التشغيل") && !headerText().includes("unsaved"), "لم يُحفظ قبل التشغيل");
    check(/\$meem '?arabic\.me'?/.test(terminal().replace(/ +\n/g, "\n")), `سطر الأمر: ${JSON.stringify(terminal().split("\n").slice(0, 3))}`);
    check(/^مرحبا من زر التشغيل$/m.test(terminal()), "ناتج البرنامج");
    check(document.querySelectorAll('[data-testid="term-tab"]').length === tabs, "فُتح تبويب جديد والطرفية النشطة خاملة");
    check(q("main-file")!.textContent!.includes("arabic.me") && q("run-status")!.textContent!.includes("finished"), "شريط الحالة");
    await shot("r1-run-ok");
    await setEditorText(original);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("حفظ الأصل", () => !headerText().includes("unsaved"));
  }],

  ["تشغيل: اسم ملف فيه فراغات وأقواس وعلامة اقتباس يُقتبس صحيحاً", async () => {
    const name = "مجلد فراغ/برنامج it's (1).me";
    await newFile(name);
    await setEditorText('print("اسم صعب يعمل")\n');
    await runAndWaitStart();
    check((await waitExit()) === "ok", "الحالة");
    check(/^اسم صعب يعمل$/m.test(terminal()), `الناتج: ${JSON.stringify(terminal().slice(0, 300))}`);
    check(terminal().includes(`meem 'مجلد فراغ/برنامج it'\\''s (1).me'`), "الاقتباس في سطر الأمر");
    await shot("r2-quoted-path");
  }],

  ["تشغيل بمدخلات: تفاعلياً في الطرفية، وبإدخال جاهز من ملف .in", async () => {
    // الوضع «نهائي» طوال الاختبار: منذ 0.7.0 يلحق --debug-mem (وضع التطوير) بالخرج تقرير ما لم يُحرَّر، فيدفع
    // سطر الأمر والملخص خارج الشاشة التي يقرؤها الاختبار
    const before = await invoke<Settings>("get_settings");
    await invoke("set_settings", { settings: { ...before, run_profile: "final" } });
    try {
      await openFile("interactive.me");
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
      check(/\[\]/.test(terminal()), "read_line() after end alidkhal");
      // الإدخال الجاهز: يُحرَّر من نافذته ويُوجَّه إلى البرنامج عند التشغيل
      await click("preset-toggle");
      await typeInto("preset-text", "منى\n41\nاخر سطر\n");
      await click("preset-save");
      await waitFor("إغلاق نافذة الإدخال", () => !q("preset-modal"));
      await runAndWaitStart();
      check((await waitExit()) === "ok", "الحالة مع الإدخال الجاهز");
      check(/< '?interactive\.in'?/.test(terminal()) && /اهلا منى/.test(terminal()) && /عمرك؟ 42$/m.test(terminal()) && /\[اخر سطر\]/.test(terminal()),
        `الناتج: ${JSON.stringify(terminal().slice(0, 400))}`);
      await shot("r3b-preset-input");
      // برنامج المستخدم الطويل بملف إدخاله: يتم حتى ملخصه
      await openFile("step2_test.me");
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
    await openFile("code_error.me");
    await runAndWaitStart();
    check((await waitExit()) === "compile", "char exit");
    check(/\[semantic error( E\d{4})?\]/.test(terminal()) && terminal().includes("hint"), "message stderr missing3");
    await shot("r4-compile-error");
    await openFile("a.me");
    const link = await waitFor("رابط الموضع", () => document.querySelector<HTMLElement>(".tlink"));
    check(link.textContent === "line 1:7", `str alrabt: ${link.textContent}`);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح ملف الخطأ", () => headerText().includes("code_error.me") && hooks().view());
    await waitFor("المؤشر عند الخطأ", () => cursorLineCol().join(":") === "1:7", 3000);
  }],

  ["تشغيل بخطأ تشغيل: ما طُبع قبله يبقى، رمز الخروج 3، والرابط يعمل", async () => {
    await openFile("crash.me");
    await runAndWaitStart();
    check((await waitExit()) === "runtime", "char exit");
    const text = terminal();
    for (const line of ["سطر 1", "سطر 2", "سطر 3", "[runtime error", "division by zero"]) check(text.includes(line), `مفقود: ${line}`);
    check(text.indexOf("سطر 3") < text.indexOf("[runtime error") && !text.includes("لا يظهر"), "الترتيب أو الاستمرار بعد الخطأ");
    await shot("r5-runtime-error");
    const link = [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-line") === "5")!;
    await openFile("a.me");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح ملف خطأ التشغيل", () => headerText().includes("crash.me") && hooks().view());
    await waitFor("المؤشر عند القسمة", () => cursorLineCol()[0] === 5, 3000);
  }],

  ["تشغيل multi الملفات: روابط «file.me:line:col» و«file.me, line N» تفتح الملف الصحيح", async () => {
    await openFile("multi/15_error_runtime_in_stdlib.me");
    await runAndWaitStart();
    check((await waitExit()) === "runtime", "char exit");
    const link = await waitFor("رابط ملف المكتبة", () =>
      [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-file") === "generic.me"));
    check(link.textContent === "generic.me:5:14", `str alrabt: ${link.textContent}`);
    await shot("r6-runtime-in-library");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح المكتبة من الرابط", () => headerText().includes("multi/generic.me") && hooks().view());
    await waitFor("المؤشر عند سطر الخطأ", () => cursorLineCol().join(":") === "5:14", 3000);
    await openFile("multi/14_error_in_stdlib.me");
    await runAndWaitStart();
    check((await waitExit()) === "compile", "char exit");
    const links = [...document.querySelectorAll<HTMLElement>(".tlink")].map((e) => `${e.getAttribute("data-file")}:${e.getAttribute("data-line")}`);
    // (الشاشة تعرض آخر الأسطر: الخطأ الثاني وملاحظته؛ الأول صعد إلى السجل)
    check(links.includes("14_error_in_stdlib.me:5") && links.includes("generic.me:3"), `روابط الطرفية: ${links}`);
    [...document.querySelectorAll<HTMLElement>(".tlink")].find((e) => e.getAttribute("data-file") === "generic.me")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    await waitFor("فتح المكتبة من الملاحظة", () => headerText().includes("multi/generic.me") && hooks().view());
    await waitFor("المؤشر عند سطر الملاحظة", () => cursorLineCol()[0] === 3, 3000);
    // نقرة بلا Ctrl تحديد لا انتقال
    await openFile("a.me");
    [...document.querySelectorAll<HTMLElement>(".tlink")][0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await sleep(400);
    check(headerText().includes("a.me"), "نقرة بلا Ctrl فتحت الملف");
  }],

  ["تشغيل ثم إيقاف: زر الإيقاف يرسل Ctrl+C (رمز 130)، والواجهة تتفاعل مع برنامج يطبع بغزارة", async () => {
    await newFile("loop.me");
    await setEditorText("z = 0\nwhile true:\n    z += 1\n");
    await runAndWaitStart();
    check(!headerText().includes("unsaved"), "لم يُحفظ قبل التشغيل");
    await checkpoint("loop-running");
    const lag = await maxUiLag(1200);
    check(statusKind() === "running" && q("stop"), "stop program2 whdh aw no zr iyqaf");
    await shot("r7-running");
    await click("stop");
    const kind = await waitExit(8000);
    await checkpoint("loop-stopped");
    check(kind === "stopped", `بعد الإيقاف: ${kind}`);
    await setEditorText("z = 0\nwhile true:\n    z += 1\n    print(\"سطر رقم \", z)\n");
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
    await openFile("arabic.me");
    await click("run");
    await waitFor("تبويب التشغيل", () => [...document.querySelectorAll('[data-testid="term-tab"]')].some((t) => t.textContent!.includes("Run")), 15000);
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
    await openFile("warning.me");
    await waitProblems(0, 2, 8000);
    await runAndWaitStart();
    let kind = await waitExit();
    check(kind === "warnings" && /^5$/m.test(terminal()) && /\[semantic warning( E\d{4})?\]/.test(terminal()), `بلا --strict: ${kind}`);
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
    await waitFor("رفض الوسيط", () => q("notice")?.textContent?.includes("managed by the editor"));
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
    check(kind === "compile", `with --strict: ${kind}`);
    check(strictScreen.includes("because of the option --strict") && !/^5$/m.test(strictScreen), "الخيار لم يُمرَّر، أو نُفّذ البرنامج");
    await waitProblems(0, 2);
    return flags.join(" ");
  }],

  ...stdlibTests,
  ...bidiTests,
  ...explorerTests,

  ["الحفظ: علامة «غير محفوظ» و Ctrl+S", async () => {
    await openFile("a.me");
    const original = editorText();
    await setEditorText(original + "// تعليق جديد\n");
    await waitFor("علامة «غير محفوظ» في العنوان", () => headerText().includes("unsaved"), 3000);
    await waitFor("علامة «غير محفوظ» في القائمة", () => q("file-a.me")!.textContent!.includes("●"), 3000);
    check(!(await diskContent("a.me")).includes("تعليق جديد"), "كُتب قبل الحفظ");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor("زوال العلامة", () => !headerText().includes("unsaved"));
    check((await diskContent("a.me")).includes("تعليق جديد"), "لم يُكتب على القرص");
  }],

  ["سجل تراجع مستقل لكل ملف", async () => {
    await openFile("a.me");
    const a0 = editorText();
    await sleep(800);     // تعديلات المحرر المتقاربة زمنياً تُدمج في خطوة تراجع واحدة
    await setEditorText(a0 + "// تعديل في ا\n");
    await openFile("b.me");
    const b0 = editorText();
    check(b0.includes("file b") && !b0.includes("file a"), "deref b wrong");
    await setEditorText(b0 + "// تعديل في ب\n");
    await openFile("a.me");
    check(editorText() === a0 + "// تعديل في ا\n", "لم يُحفظ تعديل ا عند التبديل");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === a0, `altraja in a aata: ${JSON.stringify(editorText())}`);
    // تراجعات إضافية تعود في تاريخ ا نفسه (تعديل الاختبار السابق) ولا تجلب نص ملف آخر أبداً
    for (let i = 0; i < 5; i++) {
      undo(hooks().view()!);
      await sleep(60);
      check(editorText().startsWith("// file a") && !editorText().includes("file b"), `str odd inside a: ${JSON.stringify(editorText())}`);
    }
    await setEditorText(a0);
    await openFile("b.me");
    check(editorText() === b0 + "// تعديل في ب\n", "ضاع تعديل ب");
    undo(hooks().view()!);
    await sleep(100);
    check(editorText() === b0, "التراجع في ب لم يُرجع نصه الأصلي");
    for (let i = 0; i < 5; i++) {
      undo(hooks().view()!);
      await sleep(60);
      check(editorText() === b0 && !editorText().includes("file a"), "str a zhr inside b");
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
    const message = await waitFor("message ghyab almjma almdmn", () => q("meem-problem"), 15000);
    // نسخة التطوير بلا حزمة: الرسالة تسمّي السبب والأمر الذي يُنفَّذ (لا «لا يوجد مجمّع» مبهمة)
    check(message.textContent!.includes("is not in") && message.textContent!.includes("scripts/pin-bundle.sh") && message.textContent!.includes("MEEM_BUNDLE="), message.textContent!);
    check(q("env-info")!.getAttribute("data-ok") === "false", q("env-info")!.textContent!);
    await waitFor("list almlfat", () => q("file-a.me"));
    // الرسالة فيها الأمر الدقيق لهذه الحالة، مفتوحة بحدّ أقصى للارتفاع، وتُطوى إلى سطر واحد
    const box = () => q("meem-problem")!.getBoundingClientRect();
    check(box().height <= window.innerHeight * 0.27 + 2, `message aliadad aala from hdha2: ${box().height}`);
    await shot("dev-no-bundle-message");
    q("meem-problem-more")!.click();
    await sleep(150);
    const textHeight = q("meem-problem")!.querySelector(".notice-text")!.getBoundingClientRect().height;
    check(textHeight <= 28 && box().height <= 52, `الرسالة المطوية ليست سطراً واحداً: النص ${textHeight} والشريط ${box().height}`);
    await shot("dev-no-bundle-collapsed");
    q("meem-problem-more")!.click();
    await openFile("a.me");
    await setEditorText("// التحرير يعمل بلا مجمّع\nprint(1)\n");
    check(editorText().includes("بلا مجمّع"), "التحرير معطّل بلا مجمّع");
    await sleep(1500);
    check(!q("problems") || problemsCount()?.join() === "0,0", "فحص بلا مجمّع");
    await shot("no-meem");
    out.push("PASS نسخة التطوير بلا حزمة مثبَّتة: الرسالة تذكر الأمر الدقيق (scripts/pin-bundle.sh)، والتحرير يعمل");
    // مجمّع عقده أحدث مما يدعمه المحرر
    const settings = await invoke<Record<string, unknown>>("get_settings");
    // تغيير المجمّع المخصص يعيد الفحص وحده في الخلفية
    await invoke("set_settings", { settings: { ...settings, meem_path: import.meta.env.VITE_E2E_FAKE_MEEM } });
    await waitFor("message adm twafq alaqd", () => q("meem-problem")?.textContent?.includes("newer than the editor"), 10000);
    check(/tools contract 99/.test(q("meem-problem")!.textContent!), q("meem-problem")!.textContent!);
    await shot("contract-mismatch");
    out.push("PASS mjma baqd ahdth: message adm altwafq");
    // مسار في الإعدادات لا يشير إلى ملف
    await invoke("set_settings", { settings: { ...settings, meem_path: "/لا/وجود/له/meem" } });
    await waitFor("message path wrong2", () => q("meem-problem")?.textContent?.includes("does not point to a file"), 10000);
    out.push("PASS mjma allocator msarh wrong: message wadha no2 rjwa samt ila ghyrh");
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
  if (import.meta.env.VITE_E2E_MODE === "bidi") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await bidiOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "crash1" || import.meta.env.VITE_E2E_MODE === "crash2") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    const crash = await import("./crash");
    return void (await (import.meta.env.VITE_E2E_MODE === "crash1" ? crash.crashPhase1() : crash.crashPhase2()));
  }
  if (import.meta.env.VITE_E2E_MODE === "stdlib") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await stdlibOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "build") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await buildOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "terminal") {
    // حالات الطرفية وحدها (tests/e2e/run.sh --terminal)
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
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
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await problemsOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "bundle") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await bundleOnly());
  }
  if (import.meta.env.VITE_E2E_MODE === "explorer") {
    await hooks().openProject(project);
    await waitFor("تحميل المشروع", () => q("file-a.me"));
    return void (await explorerOnly());
  }
  await hooks().openProject(project);
  await waitFor("تحميل المشروع", () => q("file-a.me"));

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
  await setEditorText(editorText() + "// unsaved on purpose\n");
  await report(`DONE failed=${failed} total=${tests.length}`);

  // إغلاق النافذة (يرسله سكربت الاختبار كما يفعل زر ✕) وفيها تعديلات غير محفوظة
  try {
    await report("WAIT-CLOSE 1");
    await waitFor("تحذير الإغلاق", () => q("close-modal"), 20000);
    check(q("close-modal")!.textContent!.includes("b.me"), "الملف غير المحفوظ غير مذكور");
    await sleep(2000);    // مهلة لالتقاط صورة النافذة
    await click("close-cancel");
    await sleep(300);
    await report("PASS ighlaq alnafdha with tadylat not mhfwza: warning, and«ilghaa» ybqy freed mftwha");

    await openFile("loop.me");
    await setEditorText("while true:\n    z = 1\n");
    await runAndWaitStart();
    await report("WAIT-CLOSE 2");
    await waitFor("تحذير الإغلاق", () => q("close-modal"), 20000);
    await report("CHECKPOINT closing-with-running-program");
    await click("close-discard");
  } catch (err) {
    await report(`FAIL إغلاق النافذة — ${(err as Error).message}`);
  }
}
