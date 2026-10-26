// التقاط الأعطال (tests/e2e/run.sh --crash): مرحلتان على الإعدادات والبيانات نفسها.
//   crash1: عطل مقصود في خيط (يُكتب في السجل والمحرر يبقى)، وخطأ في الواجهة (يُكتب في السجل)، ثم إنهاء العملية فجأة.
//   crash2: البدء التالي يعرض «أُغلق المحرر على نحو غير متوقع» بزرّي فتح مجلد السجل ونسخ مساره، والسجل فيه ما سبق.
import { invoke } from "@tauri-apps/api/core";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { check, q, report, shot, sleep, waitFor } from "./terminal";

const DATA = import.meta.env.VITE_E2E_DATA as string;
const tail = () => invoke<string[]>("crash_log_tail", { lines: 80 }).then((l) => l.join("\n"));
const openLog = () => invoke<{ content: string }>("read_file", { name: ".open-log" }).then((f) => f.content, () => "");

type Step = [name: string, body: () => Promise<string | void>];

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
      setTimeout(() => { throw new Error("خطأ مقصود في الواجهة"); }, 0);
      await sleep(800);
      const log = await tail();
      check(/\[عطل\] \[Rust\] panic في الخيط «اختبار» عند src\/crashlog\.rs:\d+:\d+: عطل مقصود في خيط/.test(log), log.slice(-600));
      check(/\[عطل\] \[الواجهة\] (Error: )?خطأ مقصود في الواجهة/.test(log), log.slice(-600));
      check(q("open-folder") !== null, "المحرر لم يبقَ");
      return "السجل فيه panic الخيط وخطأ الواجهة";
    }],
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
      check(modal.textContent!.includes("أُغلق المحرر على نحو غير متوقع"), modal.textContent!);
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
      check(log.includes("انتهى على نحو غير متوقع") && log.includes("عطل مقصود في خيط"), log.slice(-600));
      // لا محتوى ملفات المستخدم في السجل
      check(!log.includes("اطبع("), "محتوى ملف في السجل");
      q("crashed-close")!.click();
      await waitFor("إغلاق النافذة", () => !q("crashed-modal"), 3000);
      // والإغلاق السليم الآن يُنهي العلامة: بدء ثالث لن يعرض النافذة (يتحقق منه اختبار Rust)
      return dir;
    }],
    ...extra,
  ]);
  await report("DONE-NOMEEM");
}
