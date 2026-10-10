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
    check(/meem \d+\.\d+\.\d+/.test(text) && text.includes("المضمَّن") && text.includes("سليم") && /عقد 1/.test(text) && text.includes("llvmlite"), text);
    check(envInfo()!.title.includes(`${BUNDLE}/meem`) && envInfo()!.title.includes("الفحص الذاتي نجح"), envInfo()!.title);
    check(!q("meem-problem"), "رسالة مشكلة المجمّع ظاهرة والمجمّع سليم");
    check(hooks().settings()?.meem_path == null, "في الإعدادات مجمّع مخصص");
    const files = (await invoke<{ name: string }[]>("list_files")).map((f) => f.name);
    check(!files.some((f) => f.includes("my_compiler")), "ملفات المجمّع في المشروع");
    return text;
  }],

  ["الطرفية المدمجة: meem في PATH صدفتها (bash ثم zsh) من مجلد المجمّع المضمَّن، ويشغّل ملفاً مباشرة", async () => {
    await showTerminal();
    await clear();
    const bash = await whichMeem("bash");
    check(bash === `${BUNDLE}/meem`, `bash يجد meem في ${bash}`);
    await send("meem عربي.م\r");
    await waitFor("ناتج meem في bash", () => /^مرحبا بالعالم$/m.test(screenText()), 20000);
    await shot("b1-path-bash");
    const zsh = import.meta.env.VITE_E2E_ZSH as string | undefined;
    if (!zsh) return "bash فقط: zsh غير متاح (MCE_E2E_ZSH)";
    await clear();
    await send(`${zsh}\r`);
    await waitFor("محث zsh", () => /@zsh/.test(cursorLine()), 10000);
    const inZsh = await whichMeem("zsh");
    check(inZsh === `${BUNDLE}/meem`, `zsh يجد meem في ${inZsh}`);
    await send("meem مختلط.م\r");
    await waitFor("ناتج meem في zsh", () => /^العدد 42 من items/m.test(screenText()), 20000);
    await shot("b2-path-zsh");
    await send("exit\r");
    await waitFor("العودة إلى bash", () => !/@zsh/.test(cursorLine()), 8000);
    await clear();
    return "bash و zsh";
  }],

  ["«حول»: إصدار المحرر والمجمّع المضمَّن ومعلومات حزمته، و NOTICE ونصوص الرخص", async () => {
    q("about")!.click();
    await waitFor("نافذة حول", () => q("about-notice"), 8000);
    check(/^\d+\.\d+\.\d+/.test(q("about-editor")!.textContent!), `إصدار المحرر: ${q("about-editor")!.textContent}`);
    const compiler = q("about-compiler")!.textContent!;
    check(/meem \d+\.\d+\.\d+/.test(compiler) && compiler.includes("المضمَّن") && compiler.includes("سليم"), compiler);
    check(/linux|macos|windows/.test(q("about-bundle")!.textContent!) && /commit [0-9a-f]{8}/.test(q("about-bundle")!.textContent!), q("about-bundle")!.textContent!);
    const notice = q("about-notice")!.textContent!;
    check(notice.includes("llvmlite") && notice.includes("Python") && notice.includes("LLVM"), "NOTICE ناقص");
    const licenses = [...q("about-licenses")!.querySelectorAll("button")];
    check(licenses.length >= 3, `ملفات الرخص: ${licenses.length}`);
    await shot("b3-about");
    licenses.find((b) => b.textContent!.includes("llvmlite"))!.click();
    await waitFor("نص الرخصة", () => (q("about-license")?.textContent?.length ?? 0) > 200, 5000);
    check(/Redistribution|BSD|Copyright/.test(q("about-license")!.textContent!), "نص رخصة llvmlite");
    await shot("b3b-about-license");
    q("about-close")!.click();
    await waitFor("إغلاق حول", () => !q("about-modal"));
    return `${licenses.length} ملف رخصة`;
  }],

  ["مجمّع مخصص يستبدل المضمَّن؛ فحصه الذاتي في الخلفية لا يجمّد الواجهة، والتشغيل ينتظر نتيجته", async () => {
    await hooks().openFile("عربي.م");
    await showTerminal();
    await clear();
    // مجمّع مخصص فحصه الذاتي يستغرق 4 ثوانٍ (غلاف حول المضمَّن)
    await setCustom(SLOW);
    await waitFor("حالة «يُفحص»", () => state() === "checking", 3000);
    check(envInfo()!.textContent!.includes("يُفحص المجمّع"), envInfo()!.textContent!);
    await shot("b4-self-test-running");
    // الواجهة تتفاعل أثناء الفحص، وطلب التشغيل لا يجمّدها: ينتظر في الخلفية
    q("run")!.click();
    const lag = await uiLag(1500);
    check(lag < 250, `تجمّدت الواجهة أثناء الفحص الذاتي: ${lag}ms`);
    check(state() === "checking" && q("run-status")!.textContent!.includes("ينتظر فحص المجمّع"), `أثناء الفحص: ${state()} ${q("run-status")!.textContent}`);
    check(!/meem/.test(screenText().split("\n").slice(-3).join("")), "كُتب أمر التشغيل قبل انتهاء الفحص");
    await ready("custom", 20000);
    check(envInfo()!.textContent!.includes("مخصص"), envInfo()!.textContent!);
    // الطرفية فُتحت والمضمَّن في مسارها: زر التشغيل يكتب المسار الكامل للمخصص
    await waitFor("تشغيل بالمجمّع المخصص", () => screenText().replace(/\n/g, "").includes(`${SLOW} 'عربي.م'`) && /^مرحبا بالعالم$/m.test(screenText()), 20000);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 20000);
    await shot("b5-custom-compiler");
    // طرفية جديدة: مجلد المخصص أول مسارها
    q("term-new")!.click();
    await sleep(1500);
    await showTerminal();
    const found = await whichMeem("custom");
    check(found === SLOW, `الطرفية الجديدة تجد meem في ${found}`);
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
    const problem = await waitFor("رسالة فشل الفحص الذاتي", () => (q("meem-problem")?.textContent?.includes("الفحص الذاتي") ? q("meem-problem") : null), 15000);
    check(problem.textContent!.includes("تعذّر تحميل LLVM") && problem.textContent!.includes("المجمّع المخصص"), problem.textContent!);
    check(state() === "false", `حالة الشريط: ${state()}`);
    const refused = await invoke("run_command", { name: "عربي.م" }).then(() => false, (e) => String(e).includes("الفحص الذاتي"));
    check(refused, "التشغيل لم يُرفض بمجمّع فحصه فاشل");
    await shot("b6-self-test-failed");
    await setCustom(null);
    await ready("bundled", 30000);
    check(!q("meem-problem"), "بقيت رسالة المشكلة بعد العودة للمضمَّن");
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
