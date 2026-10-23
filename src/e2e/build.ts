// أمر «بناء» في سيناريو الاختبار (tests/e2e/run.sh --build، و MEEM_BUNDLE يشير إلى حزمة فيها meem build):
// الأمر لا يظهر إلا إن أعلن المجمّع الدعم، الناتج بجوار المصدر أو باسم مختار، الأخطاء في قائمة المشاكل، وتشغيل الناتج.
import { invoke } from "@tauri-apps/api/core";
import type { EditorView } from "@codemirror/view";
import type { Settings } from "../types";
import { Test, check, clear, q, report, screenText, shot, showTerminal, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void>; view: () => EditorView | null; tables: () => { info: { features: string[] } } }
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const WITH_BUILD = import.meta.env.VITE_E2E_BUILD_MEEM as string;
const LOGGED = import.meta.env.VITE_E2E_LOGGED_MEEM as string;
const OLD = import.meta.env.VITE_E2E_OLD_MEEM as string;
const CALLS = ".meem-calls.log";
interface Options { build_options: { flag: string }[]; options: { flag: string }[]; optimize: string | null; optimize_default: boolean; cpu_native: string | null; source: string }
/** أسطر سجل المجمّع المسجِّل (وسائط كل استدعاء) التي تبدأ بـ build. */
const buildCalls = async () =>
  (await invoke<{ content: string }>("read_file", { name: CALLS }).then((f) => f.content, () => "")).split("\n").filter((l) => l.startsWith("build "));
const useCompiler = async (path: string) => {
  await setCustom(path);
  await waitFor("المجمّع المخصص جاهز", () => q("env-info")?.getAttribute("data-source") === "custom" && q("env-info")?.getAttribute("data-ok") === "true", 60000);
  await sleep(600);
};
const listed = (dir: string) => invoke<{ name: string }[]>("tree_list", { dir, hidden: true }).then((e) => e.map((x) => x.name));
const setCustom = async (path: string | null) => {
  const settings = await invoke<Settings>("get_settings");
  await invoke("set_settings", { settings: { ...settings, meem_path: path } });
};
const status = () => q("run-status")?.textContent ?? "";
async function typeInto(id: string, text: string) {
  const el = (await waitFor(`الحقل ${id}`, () => q(id))) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, text);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(80);
}
async function open(name: string) {
  await hooks().openFile(name);
  await waitFor(`فتح ${name}`, () => q("header-file")?.textContent?.includes(name) && hooks().view());
}

export const buildTests: Test[] = [
  ["بناء: الأمر لا يظهر ما لم يعلن المجمّع دعمه (features)، ويظهر حين يعلنه", async () => {
    await waitFor("جاهزية المجمّع", () => q("env-info")?.getAttribute("data-ok") === "true", 60000);
    await open("عربي.م");
    const declared = hooks().tables().info.features.includes("build");
    check(Boolean(q("build")) === declared, `زر البناء ${q("build") ? "ظاهر" : "غائب"} والمجمّع ${declared ? "يعلن" : "لا يعلن"} build`);
    const before = declared ? "المجمّع يعلن build" : "المجمّع الحالي لا يعلن build في features: الزر غائب";
    // مجمّع مخصص فوق الحزمة نفسها يعلن الدعم
    await setCustom(WITH_BUILD);
    await waitFor("ظهور زر البناء", () => q("build") && q("env-info")?.getAttribute("data-source") === "custom", 30000);
    check(q("build")!.title.includes("عربي.م"), q("build")!.title);
    await shot("k1-build-button");
    return before;
  }],

  ["بناء: الناتج بجوار المصدر باسمه، شريط النجاح، و«تشغيل الناتج» في الطرفية", async () => {
    await open("عربي.م");
    q("build")!.click();
    const field = (await waitFor("نافذة البناء", () => q("build-output"))) as HTMLInputElement;
    check(field.value === "عربي", `الاسم الافتراضي: ${field.value}`);
    await waitFor("خيارات البناء من المجمّع", () => q("build-flag---static") && q("build-flag---dynamic"), 8000);
    check(!q("build-flag---target") && !q("build-flag---json") && !q("build-flag---strict"), "خيار يأخذ قيمة أو خيار تشغيل بين خيارات البناء");
    await shot("k2-build-dialog");
    q("build-confirm")!.click();
    const bar = await waitFor("شريط النجاح", () => q("built"), 60000);
    check(bar.textContent!.includes("بُني الملف التنفيذي: عربي") && bar.textContent!.includes("ساكن"), bar.textContent!);
    check(status().includes("بُني: عربي") && (await listed("")).includes("عربي"), `الحالة: ${status()}`);
    check(q("problems")?.getAttribute("data-errors") === "0", "أخطاء بعد بناء ناجح");
    await waitFor("الناتج في شجرة الملفات", () => q("file-عربي"), 5000);
    await showTerminal();
    await clear();
    q("run-built")!.click();
    await waitFor("تشغيل الناتج", () => /\$ ?'?\.\/عربي'?\s*$/m.test(screenText()) || screenText().includes("./عربي"), 8000);
    await waitFor("ناتج البرنامج المبني", () => /^مرحبا بالعالم$/m.test(screenText()), 15000);
    check(!/meem /.test(screenText()), "الناتج شُغّل عبر meem لا مباشرة");
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 15000);
    await shot("k3-built-and-run");
    return bar.textContent!.slice(0, 90);
  }],

  ["بناء: اسم يختاره المستخدم في مجلد فرعي، ورفض الأسماء غير الصالحة، وخيار --dynamic", async () => {
    await open("مختلط.م");
    q("build")!.click();
    await waitFor("نافذة البناء", () => q("build-output"));
    for (const bad of ["../خارج", "/tmp/س", "مختلط.م", "آخر.م", "", "-س"]) {
      await typeInto("build-output", bad);
      check(q("build-output-error") && (q("build-confirm") as HTMLButtonElement).disabled, `قُبل اسم الناتج ${JSON.stringify(bad)}`);
    }
    await typeInto("build-output", "متعدد/برنامج مبني");
    check(!q("build-output-error"), "رُفض اسم صالح");
    (await waitFor("خيار الربط الحركي", () => q("build-flag---dynamic"), 8000)).click();
    q("build-confirm")!.click();
    const bar = await waitFor("شريط النجاح", () => (q("built")?.textContent?.includes("متعدد/برنامج مبني") ? q("built") : null), 60000);
    check(bar.textContent!.includes("حركي"), bar.textContent!);
    check((await listed("متعدد")).includes("برنامج مبني") && !(await listed("")).includes("مختلط"), "مكان الناتج");
    await clear();
    q("run-built")!.click();
    await waitFor("تشغيل الناتج باسمه المقتبس", () => screenText().includes("'./متعدد/برنامج مبني'") && /العدد 42 من items/.test(screenText()), 15000);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 15000);
    // الخلفية ترفض ما يخرج من المشروع أو يكتب فوق مصدر، ولو تجاوز أحد الواجهة
    for (const output of ["../خارج", "ا.م", "متعدد"]) {
      check(await invoke("build_program", { name: "مختلط.م", output, flags: [] }).then(() => false, () => true), `الخلفية قبلت الناتج ${output}`);
    }
    check(await invoke("build_program", { name: "مختلط.م", output: null, flags: ["--target"] }).then(() => false, () => true), "قُبل خيار يأخذ قيمة");
  }],

  ["بناء: أخطاء الترجمة في قائمة المشاكل نفسها، ولا ملف ولا شريط نجاح", async () => {
    await open("خطأ_كود.م");
    q("build")!.click();
    (await waitFor("زر البناء", () => q("build-confirm"))).click();
    await waitFor("فشل البناء", () => status().includes("فشل البناء"), 60000);
    const rows = await waitFor("قائمة المشاكل", () => {
      const r = [...document.querySelectorAll<HTMLElement>('[data-testid="problem"]')];
      return q("problems-panel") && r.length === 1 ? r : null;
    }, 5000);
    check(rows[0].textContent!.includes("خطأ_كود.م:1:6") && rows[0].textContent!.includes("غير_معرف"), rows[0].textContent!);
    check(!q("built") && !(await listed("")).includes("خطأ_كود"), "ناتج أو شريط نجاح مع فشل البناء");
    rows[0].querySelector<HTMLElement>(".problem-main")!.click();
    await waitFor("التفاصيل", () => q("problem-details"));
    await shot("k4-build-errors");
    // ملف غير محفوظ: يُحفظ قبل البناء، فيُبنى ما في المحرر
    const view = hooks().view()!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'اطبع("أُصلح ثم بُني")\n' } });
    await sleep(150);
    q("build")!.click();
    (await waitFor("زر البناء", () => q("build-confirm"))).click();
    await waitFor("البناء بعد الإصلاح", () => q("built")?.textContent?.includes("خطأ_كود"), 60000);
    check(!q("header-file")!.textContent!.includes("غير محفوظ"), "لم يُحفظ الملف قبل البناء");
    await clear();
    q("run-built")!.click();
    await waitFor("ناتج النسخة المصححة", () => /^أُصلح ثم بُني$/m.test(screenText()), 15000);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 15000);
    await setCustom(null);
  }],

  ["بناء (0.6.0): «محسّن» ظاهر ومفعّل افتراضياً بلا -O، وإلغاؤه يمرّر -O0؛ والخيارات من --list-options", async () => {
    await useCompiler(LOGGED);
    await open("عربي.م");
    const features = hooks().tables().info.features;
    check(features.includes("build-o0") && features.includes("list-options"), `الحزمة لا تعلن build-o0 و list-options: ${features}`);
    const options = await invoke<Options>("compiler_options");
    check(options.source === "list-options", `مصدر الخيارات: ${options.source}`);
    check(options.optimize_default === true && Boolean(options.optimize), `«محسّن»: ${options.optimize_default} ${options.optimize}`);
    const own = ["-O", "-O0", "-o", "--cpu=native"];
    check(!options.build_options.some((o) => own.includes(o.flag)), `خيار يديره المحرر بين خيارات البناء العامة: ${options.build_options.map((o) => o.flag)}`);
    check(options.options.some((o) => o.flag === "--strict") && !options.options.some((o) => ["--", "--check", "--json", "--static", "--cpu=native"].includes(o.flag)), `خيارات التشغيل: ${options.options.map((o) => o.flag)}`);
    // 1) الافتراضي: «محسّن» مفعّل، ولا -O ولا -O0 في الأمر، والمجمّع يؤكد optimized
    q("build")!.click();
    const box = (await waitFor("خيار «محسّن»", () => q("build-optimize"), 8000)) as HTMLInputElement;
    check(box.checked, "«محسّن» غير مفعّل افتراضياً");
    const row = q("build-optimize-row")!.textContent!;
    check(row.includes("محسّن") && row.includes("O2") && row.includes("-O0"), row);
    check(!q("build-native-cpu"), "تنبيه المعالج ظاهر و--cpu=native غير مفعّل");
    await typeInto("build-output", "عربي_محسّن");
    await shot("k5-build-optimized");
    q("build-confirm")!.click();
    await waitFor("بناء محسّن", () => q("built")?.textContent?.includes("عربي_محسّن"), 90000);
    check(q("built")!.textContent!.includes("محسّن"), q("built")!.textContent!);
    let calls = await buildCalls();
    const words = (i: number) => calls[i]?.split(" ") ?? [];
    check(calls.length === 1 && !words(0).includes("-O") && !words(0).includes("-O0") && words(0)[3].endsWith("/عربي_محسّن") && calls[0].endsWith("--json"), `الأمر المحسّن: ${calls}`);
    await showTerminal();
    await clear();
    q("run-built")!.click();
    await waitFor("ناتج الملف المحسّن", () => /^مرحبا بالعالم$/m.test(screenText()), 15000);
    await waitFor("انتهاء التشغيل", () => q("run-status")?.getAttribute("data-kind") === "finished", 15000);
    await shot("k6-built-optimized");
    // 2) إلغاء «محسّن»: -O0 في الأمر، والمجمّع يؤكد أنه غير محسَّن
    q("build")!.click();
    (await waitFor("خيار «محسّن»", () => q("build-optimize"), 8000)).click();
    check(!(q("build-optimize") as HTMLInputElement).checked, "الإلغاء لم يُطبَّق");
    await typeInto("build-output", "عربي_عادي");
    q("build-confirm")!.click();
    await waitFor("بناء بلا تحسين", () => q("built")?.textContent?.includes("عربي_عادي"), 90000);
    check(!q("built")!.textContent!.includes("محسّن"), q("built")!.textContent!);
    calls = await buildCalls();
    check(calls.length === 2 && words(1)[4] === "-O0" && !words(1).includes("-O"), `الأمر بلا تحسين: ${calls[1]}`);
    return `${calls[0].replace(/-o \S*\//, "-o …/")} | ${calls[1].replace(/-o \S*\//, "-o …/")}`;
  }],

  ["إعدادات (0.6.0): --cpu=native يظهر بتنبيه أن الناتج قد لا يعمل على جهاز آخر، ويُمرَّر إلى البناء وحده", async () => {
    // المجمّع المسجِّل ما زال المخصص (من الاختبار السابق)
    const options = await invoke<Options>("compiler_options");
    check(Boolean(options.cpu_native), `--cpu=native غير معلن: ${options.cpu_native}`);
    q("settings")!.click();
    const box = (await waitFor("خيار المعالج في الإعدادات", () => q("settings-build-flag---cpu=native"), 8000)) as HTMLInputElement;
    const text = box.closest("label")!.textContent!;
    check(text.includes("--cpu=native") && text.includes("قد لا يعمل على جهاز غير هذا"), text);
    check(!box.checked, "مفعّل افتراضياً");
    box.click();
    await shot("k8-settings-cpu-native");
    q("settings-save")!.click();
    await waitFor("حفظ الإعدادات", () => !q("settings-modal"));
    check((await invoke<Settings>("get_settings")).run_flags["--cpu=native"] === true, "لم يُحفظ");
    // نافذة الإعدادات تحفظ نسخة الواجهة من الإعدادات، والمجمّع المسجِّل عُيّن عبر الخلفية مباشرة: يُعاد تعيينه
    // (setCustom يُبقي run_flags)، كي تُرى أوامر البناء في سجله
    await useCompiler(LOGGED);
    check((await invoke<Settings>("get_settings")).run_flags["--cpu=native"] === true, "ضاع الخيار بعد إعادة تعيين المجمّع");
    // التشغيل لا يمرّره (خيار بناء)
    const run = await invoke<{ args: string[] }>("run_command", { name: "عربي.م" });
    check(!run.args.includes("--cpu=native"), `التشغيل يمرّره: ${run.args}`);
    // البناء يمرّره، ونافذة البناء تنبّه إليه
    const before = (await buildCalls()).length;
    q("build")!.click();
    const note = await waitFor("تنبيه المعالج في نافذة البناء", () => q("build-native-cpu"), 8000);
    check(note.textContent!.includes("قد لا يعمل الناتج على جهاز آخر"), note.textContent!);
    await typeInto("build-output", "عربي_معالج");
    q("build-confirm")!.click();
    await waitFor("بناء بتعليمات المعالج", () => q("built")?.textContent?.includes("عربي_معالج"), 90000);
    const calls = await buildCalls();
    check(calls.length === before + 1 && calls[before].split(" ").includes("--cpu=native"), `الأمر: ${calls[before]}`);
    const settings = await invoke<Settings>("get_settings");
    await invoke("set_settings", { settings: { ...settings, run_flags: { ...settings.run_flags, "--cpu=native": false } } });
    return calls[before].replace(/-o \S*\//, "-o …/");
  }],

  ["بناء: مجمّع لا يعلن build-opt ولا build-o0 ولا list-options: «محسّن» يختفي، والخلفية ترفض -O، والخيارات من نص --help", async () => {
    await useCompiler(OLD);
    await open("عربي.م");
    // وصف اللغة يُعاد تحميله بعد تبديل المجمّع: ننتظر ميزات المجمّع الأقدم
    await waitFor("ميزات المجمّع الأقدم", () => !hooks().tables().info.features.includes("build-opt"), 30000);
    check(!hooks().tables().info.features.includes("build-opt") && !hooks().tables().info.features.includes("list-options"), "المجمّع القديم يعلن الميزتين");
    const options = await invoke<Options>("compiler_options");
    check(options.source === "help", `مصدر الخيارات: ${options.source}`);
    check(options.optimize === null, `«محسّن» معروض لمجمّع لا يعلنه: ${options.optimize}`);
    check(options.build_options.some((o) => o.flag === "--static") && options.options.some((o) => o.flag === "--strict"), "محلل المساعدة لم يجد الخيارات");
    q("build")!.click();
    await waitFor("خيارات البناء من نص المساعدة", () => q("build-flag---static") && q("build-flag---dynamic"), 8000);
    await sleep(500);
    check(!q("build-optimize") && !q("build-optimize-row"), "«محسّن» ظاهر مع مجمّع لا يعلن build-opt");
    check(options.cpu_native === null, `--cpu=native مع مجمّع لا يعلنه: ${options.cpu_native}`);
    await shot("k7-build-no-optimize");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await waitFor("إغلاق نافذة البناء", () => !q("build-modal"));
    const before = (await buildCalls()).length;
    const refusedOff = await invoke("build_program", { name: "عربي.م", output: null, flags: ["-O0"] }).then(() => "", (e) => String(e));
    check(refusedOff.includes("-O0"), `الخلفية قبلت -O0: ${refusedOff}`);
    const refused = await invoke("build_program", { name: "عربي.م", output: null, flags: ["-O"] }).then(() => "", (e) => String(e));
    check(refused.includes("-O") && (await buildCalls()).length === before, `الخلفية قبلت -O: ${refused}`);
    await setCustom(null);
    await waitFor("العودة إلى المضمَّن", () => q("env-info")?.getAttribute("data-source") === "bundled" && q("env-info")?.getAttribute("data-ok") === "true", 60000);
    return `المصدر ${options.source}؛ الرفض: ${refused}`;
  }],
];

export async function buildOnly() {
  let failed = 0;
  for (const [name, body] of buildTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      failed++;
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)} [${status()}] [${q("notice")?.textContent ?? ""}] [${q("meem-problem")?.textContent?.slice(0, 160) ?? ""}]`);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await sleep(400);
    }
  }
  await setCustom(null).catch(() => undefined);
  await report(`NOTE البناء: فشل ${failed} من ${buildTests.length}`);
  await report("DONE-NOMEEM");
}
