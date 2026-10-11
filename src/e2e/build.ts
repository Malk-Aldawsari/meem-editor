// أمر «بناء» في سيناريو الاختبار (tests/e2e/run.sh --build، و MEEM_BUNDLE يشير إلى حزمة فيها meem build):
// الأمر لا يظهر إلا إن أعلن المجمّع الدعم، الناتج بجوار المصدر أو باسم مختار، الأخطاء في قائمة المشاكل، وتشغيل الناتج.
import { invoke } from "@tauri-apps/api/core";
import type { EditorView } from "@codemirror/view";
import type { Settings } from "../types";
import { Test, check, clear, q, report, screenText, shot, showTerminal, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void>; view: () => EditorView | null; tables: () => { info: { features: string[] } } }
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const WITH_BUILD = import.meta.env.VITE_E2E_BUILD_MEEM as string;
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
