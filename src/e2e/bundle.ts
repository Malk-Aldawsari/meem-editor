// المجمّع المضمَّن في سيناريو الاختبار: الحالة في الواجهة، PATH الطرفية (bash و zsh)، نافذة «حول»، المجمّع المخصص،
// الفحص الذاتي في الخلفية (الواجهة لا تنتظره)، ورسالة التثبيت التالف.
import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../types";
import { Test, check, clear, cursorLine, q, report, screenText, send, shot, showTerminal, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void>; settings: () => Settings | null }
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const BUNDLE = import.meta.env.VITE_E2E_BUNDLE as string;
const SLOW = import.meta.env.VITE_E2E_SLOW_MEEM as string;
const BROKEN = import.meta.env.VITE_E2E_BROKEN_MEEM as string;
const envInfo = () => q("env-info");
const state = () => envInfo()?.getAttribute("data-ok");
const setCustom = async (path: string | null) => {
  const settings = await invoke<Settings>("get_settings");
  await invoke("set_settings", { settings: { ...settings, meem_path: path } });
};
const ready = (source: string, timeoutMs = 20000) =>
  waitFor(`المجمّع ${source} سليم`, () => state() === "true" && envInfo()!.getAttribute("data-source") === source, timeoutMs);
/** أقصى تأخر لحلقة أحداث الواجهة خلال مدة (ms). */
async function uiLag(durationMs: number) {
  let worst = 0;
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const t = Date.now();
    await sleep(40);
    worst = Math.max(worst, Date.now() - t - 40);
  }
  return worst;
}
/** أين تجد الصدفة الأمر meem. */
async function whichMeem(tag: string) {
  await send(`echo "${tag}=$(command -v meem)="\r`);
  // المسار الطويل قد يلتف على سطرين: تُضم الأسطر. سطر الأمر نفسه فيه «$(» بعد العلامة فلا يطابق
  return waitFor(`مسار meem (${tag})`, () => new RegExp(`${tag}=(/[^=\\s]*)=`).exec(screenText().replace(/\n/g, ""))?.[1], 8000);
}

export const bundleTests: Test[] = [
  ["المجمّع المضمَّن: يُستعمل بلا إعداد، فحصه الذاتي نجح، والواجهة تبيّن النسخة والإصدار", async () => {
    await ready("bundled", 60000);
    const text = envInfo()!.textContent ?? "";
    check(/meem \d+\.\d+\.\d+/.test(text) && text.includes("bundled") && text.includes("working") && /contract \d+/.test(text) && text.includes("llvmlite"), text);
    check(envInfo()!.title.includes(`${BUNDLE}/meem`) && envInfo()!.title.includes("the self-check passed"), envInfo()!.title);
    check(!q("meem-problem"), "message mshkla almjma zahra walmjma sound");
    check(hooks().settings()?.meem_path == null, "in aliadadat mjma allocator");
    // نسخة التطوير وجدت الحزمة وحدها (بلا MEEM_BUNDLE في وضع --bundle: من ‎../.bundles‎)
    const origin = envInfo()!.getAttribute("data-origin");
    check(origin === (import.meta.env.VITE_E2E_MODE === "bundle" ? "pinned" : "env"), `مصدر الحزمة: ${origin}`);
    const files = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(!files.some((f) => f.includes("my_compiler")), "ملفات المجمّع في المشروع");
    return text;
  }],

  ["الطرفية المدمجة: meem في PATH صدفتها (bash ثم zsh) من مجلد المجمّع المضمَّن، ويشغّل ملفاً مباشرة", async () => {
    await showTerminal();
    await clear();
    const bash = await whichMeem("bash");
    check(bash === `${BUNDLE}/meem`, `bash yjd meem in ${bash}`);
    // ما يضبطه المحرر لنفسه لعرض WebKit لا يتسرب إلى الصدفة
    await send('echo "wk=[${WEBKIT_DISABLE_COMPOSITING_MODE:-}]"\r');
    await waitFor("بيئة الصدفة", () => /^wk=\[\]$/m.test(screenText()), 5000);
    await send("meem arabic.me\r");
    await waitFor("result meem in bash", () => /^مرحبا بالعالم$/m.test(screenText()), 20000);
    await shot("b1-path-bash");
    const zsh = import.meta.env.VITE_E2E_ZSH as string | undefined;
    if (!zsh) return "bash فقط: zsh غير متاح (MCE_E2E_ZSH)";
    await clear();
    await send(`${zsh}\r`);
    await waitFor("محث zsh", () => /@zsh/.test(cursorLine()), 10000);
    const inZsh = await whichMeem("zsh");
    check(inZsh === `${BUNDLE}/meem`, `zsh yjd meem in ${inZsh}`);
    await send("meem mixed.me\r");
    await waitFor("result meem in zsh", () => /^العدد 42 من items/m.test(screenText()), 20000);
    await shot("b2-path-zsh");
    await send("exit\r");
    await waitFor("العودة إلى bash", () => !/@zsh/.test(cursorLine()), 8000);
    await clear();
    return "bash and zsh";
  }],

  ["«حول»: إصدار المحرر والمجمّع المضمَّن ومعلومات حزمته، و NOTICE ونصوص الرخص", async () => {
    q("about")!.click();
    await waitFor("nafdha convert", () => q("about-notice"), 8000);
    check(/^\d+\.\d+\.\d+/.test(q("about-editor")!.textContent!), `إصدار المحرر: ${q("about-editor")!.textContent}`);
    const compiler = q("about-compiler")!.textContent!;
    check(/meem \d+\.\d+\.\d+/.test(compiler) && compiler.includes("bundled") && compiler.includes("working"), compiler);
    check(/linux|macos|windows/.test(q("about-bundle")!.textContent!) && /commit [0-9a-f]{8}/.test(q("about-bundle")!.textContent!), q("about-bundle")!.textContent!);
    const notice = q("about-notice")!.textContent!;
    check(notice.includes("llvmlite") && notice.includes("Python") && notice.includes("LLVM"), "NOTICE ناقص");
    const licenses = [...q("about-licenses")!.querySelectorAll("button")];
    check(licenses.length >= 3, `fs alrkhs: ${licenses.length}`);
    await shot("b3-about");
    licenses.find((b) => b.textContent!.includes("llvmlite"))!.click();
    await waitFor("str alrkhsa", () => (q("about-license")?.textContent?.length ?? 0) > 200, 5000);
    check(/Redistribution|BSD|Copyright/.test(q("about-license")!.textContent!), "str rkhsa llvmlite");
    await shot("b3b-about-license");
    // رخص مكوّنات المحرر نفسه
    const count = await waitFor("رخص مكوّنات المحرر", () => q("about-components-count")?.textContent, 8000);
    const components = [...q("about-components")!.querySelectorAll("button")];
    check(components.length > 200 && /\d+ Rust crates and \d+ npm packages/.test(count), `المكوّنات: ${components.length} — ${count}`);
    check(["tauri", "react", "@codemirror/view", "alacritty_terminal"].every((name) => q(`component-${name}`)), "مكوّن رئيسي ناقص");
    // الخط المضمَّن أولاً ثم tauri
    check(components[0].textContent!.includes("Cairo") && components[1].textContent!.includes("tauri"),
      `أول القائمة: ${components[0].textContent} ثم ${components[1].textContent}`);
    q("component-react")!.click();
    await waitFor("str rkhsa React", () => /MIT License[\s\S]*Permission is hereby granted/.test(q("about-component-license")?.textContent ?? ""), 5000);
    q("about-component-license")!.scrollIntoView({ block: "end" });
    await shot("b3c-about-editor-licenses");
    q("about-close")!.click();
    await waitFor("ighlaq convert", () => !q("about-modal"));
    return `${licenses.length} file rkhsa llmjma, and${components.length} mkwna llmhrr`;
  }],

  ["مجمّع مخصص يستبدل المضمَّن؛ فحصه الذاتي في الخلفية لا يجمّد الواجهة، والتشغيل ينتظر نتيجته", async () => {
    await hooks().openFile("arabic.me");
    await showTerminal();
    await clear();
    // مجمّع مخصص فحصه الذاتي يستغرق 4 ثوانٍ (غلاف حول المضمَّن)
    await setCustom(SLOW);
    await waitFor("حالة «يُفحص»", () => state() === "checking", 3000);
    check(envInfo()!.textContent!.includes("Checking the compiler"), envInfo()!.textContent!);
    await shot("b4-self-test-running");
    // الواجهة تتفاعل أثناء الفحص، وطلب التشغيل لا يجمّدها: ينتظر في الخلفية
    q("run")!.click();
    const lag = await uiLag(1500);
    check(lag < 250, `تجمّدت الواجهة أثناء الفحص الذاتي: ${lag}ms`);
    check(state() === "checking" && q("run-status")!.textContent!.includes("compiler"), `أثناء الفحص: ${state()} ${q("run-status")!.textContent}`);
    check(!/meem/.test(screenText().split("\n").slice(-3).join("")), "كُتب أمر التشغيل قبل انتهاء الفحص");
    await ready("custom", 20000);
    check(envInfo()!.textContent!.includes("custom"), envInfo()!.textContent!);
    // الطرفية فُتحت والمضمَّن في مسارها: زر التشغيل يكتب المسار الكامل للمخصص
    await waitFor("تشغيل بالمجمّع المخصص", () => / arabic\.me|'arabic\.me'/.test(screenText().replace(/\n/g, "")) && screenText().replace(/\n/g, "").includes(SLOW) && /^مرحبا بالعالم$/m.test(screenText()), 20000);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 20000);
    await shot("b5-custom-compiler");
    // طرفية جديدة: مجلد المخصص أول مسارها
    q("term-new")!.click();
    await sleep(1500);
    await showTerminal();
    const found = await whichMeem("custom");
    check(found === SLOW, `altrfya fresh tjd meem in ${found}`);
    const closes = [...document.querySelectorAll<HTMLElement>('[data-testid="term-close"]')];
    closes[closes.length - 1].click();
    await sleep(500);
    // العودة للمضمَّن
    await setCustom(null);
    await ready("bundled", 30000);
    return `أقصى تأخر للواجهة أثناء الفحص ${lag}ms`;
  }],

  ["فحص ذاتي فاشل: رسالة «تثبيت تالف / لا يعمل» بسبب المجمّع نفسه، ولا فحص ولا تشغيل بنسخة تالفة", async () => {
    await setCustom(BROKEN);
    try {
    const problem = await waitFor("message fail check self", () => (q("meem-problem")?.textContent?.includes("self-check") ? q("meem-problem") : null), 15000);
    check(problem.textContent!.includes("could not load LLVM") && problem.textContent!.includes("custom compiler"), problem.textContent!);
    check(state() === "false", `حالة الشريط: ${state()}`);
    const refused = await invoke("run_command", { name: "arabic.me" }).then(() => false, (e) => String(e).includes("self-check"));
    check(refused, "التشغيل لم يُرفض بمجمّع فحصه فاشل");
    await shot("b6-self-test-failed");
    } finally { await setCustom(null); }
    await ready("bundled", 30000);
    check(!q("meem-problem"), "بقيت رسالة المشكلة بعد العودة للمضمَّن");
  }],

  ["سجل تصحيح الإدخال (MEEM_DEBUG_INPUT): أحداث المفاتيح والإدخال وما كُتب إلى الـ PTY وأمر زر التشغيل", async () => {
    const file = await invoke<string | null>("debug_input_file");
    if (!file) return "MEEM_DEBUG_INPUT not mdbwt in hdha mode: no record (kma yjb)";
    await showTerminal();
    await clear();
    // حرف مكتوب قبل زر التشغيل (كالحرف الدخيل): زر التشغيل يمحو السطر قبل أمره، فلا يفسده
    const input = q("terminal-input") as HTMLTextAreaElement;
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ل", code: "KeyG", bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "ل");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "ل", inputType: "insertText" }));
    await waitFor("الحرف في سطر الصدفة", () => cursorLine().endsWith("ل"), 4000);
    await report("XKEY Home");
    await sleep(900);
    await hooks().openFile("arabic.me");
    q("run")!.click();
    await waitFor("ناتج التشغيل", () => /^مرحبا بالعالم$/m.test(screenText()), 20000);
    check(!/unknown option|command not found/.test(screenText()) && /meem '?arabic\.me'?( --[a-z-]+)*$/m.test(screenText().replace(/\n(?=\S*--)/g, "")), `أمر التشغيل فسد: ${screenText().slice(0, 300)}`);
    await sleep(500);
    const log = (await invoke<{ content: string }>("read_file", { name: file.slice(file.lastIndexOf("/") + 1) })).content;
    const lines = log.trim().split("\n");
    check(lines.length <= 100 && lines.every((l) => /^#\d+ t=\d+ /.test(l)), `شكل السجل: ${lines.length} سطراً`);
    for (const needle of [
      'keydown trusted=false target=terminal-input key="ل" code=KeyG', 'input trusted=false target=terminal-input inputType=insertText data="ل"',
      'pty-write term=', 'bytes="ل"', 'keydown trusted=true', 'key="Home" code=Home', 'run-button term=', "command=\"meem arabic.me", 'bytes="\\u{5}\\u{15}meem ',
    ]) check(log.includes(needle), `السجل بلا: ${needle}\n${lines.slice(-12).join("\n")}`);
    await report(`NOTE سجل الإدخال: ${lines.length} سطراً، آخره: ${lines[lines.length - 1].slice(0, 160)}`);
    return file;
  }],
];

/** تشغيل هذه الحالات وحدها (tests/e2e/run.sh --bundle). */
export async function bundleOnly() {
  let failed = 0;
  for (const [name, body] of bundleTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      failed++;
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)} [الحالة=${state()} ${q("meem-problem")?.textContent?.slice(0, 200) ?? ""}]`);
      await setCustom(null).catch(() => undefined);
      await sleep(500);
    }
  }
  await report(`NOTE المجمّع المضمَّن: فشل ${failed} من ${bundleTests.length}`);
  await report("DONE-NOMEEM");
}
