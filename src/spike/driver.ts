// تجربة الطرفية: سكربت يجرّب حالات القبول التسع على الطرفية الحقيقية ويطلب لقطة لكل واحدة
// (السكربت الخارجي tests/spike/run.sh يلتقطها عند سطر SHOT في السجل). يُحمَّل مع VITE_SPIKE_AUTO=1.
import { invoke } from "@tauri-apps/api/core";
import type { SpikeHooks } from "./SpikePage";
import type { Snapshot } from "./DomTerminal";

const hooks = () => (window as unknown as { __spike: SpikeHooks }).__spike;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report = (line: string) => invoke("e2e_report", { line });
const send = (data: string) => invoke("term_write", { id: hooks().id(), data });

async function waitFor<T>(what: string, probe: () => T | null | undefined | false, timeoutMs = 10000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = probe();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`انتهت مهلة انتظار: ${what}`);
    await sleep(25);
  }
}

const rowText = (s: Snapshot, y: number) => (s.all?.[y]?.runs ?? []).map((r) => r.t).join("");
const screenText = () => {
  const s = hooks().snapshot();
  return s ? Array.from({ length: s.rows }, (_, y) => rowText(s, y)).join("\n") : "";
};
const cursorLine = () => {
  const s = hooks().snapshot()!;
  return rowText(s, s.cursor[0]);
};
const waitText = (re: RegExp, timeoutMs = 10000) => waitFor(`النص ${re}`, () => re.test(screenText()), timeoutMs);

async function shot(name: string) {
  await sleep(350);
  await report(`SHOT ${name}`);
  await sleep(1300);
}

/** ضغطة مفتاح حقيقية على حقل إدخال الطرفية (تمر بمسار لوحة المفاتيح كله، لا بالكتابة المباشرة إلى الـ PTY). */
async function key(key: string, init: Partial<KeyboardEventInit> = {}) {
  const el = document.querySelector<HTMLTextAreaElement>('[data-testid="dom-terminal-input"]')!;
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  await sleep(120);
}

/** أين رُسم المؤشر فعلاً: عمود الشاشة المرئي (من يسار السطر بعرض الخلايا)، مقابل عمود المؤشر المنطقي. */
function cursorWhere(): string {
  const s = hooks().snapshot()!;
  const cur = document.querySelector<HTMLElement>('[data-testid="dom-terminal"] .tcur');
  const row = cur?.closest<HTMLElement>(".trow");
  const probe = document.querySelector<HTMLElement>(".tprobe")!;
  const cw = probe.getBoundingClientRect().width / 20;
  const visual = cur && row ? Math.round(((cur.getBoundingClientRect().left - row.getBoundingClientRect().left) / cw) * 10) / 10 : NaN;
  return `المنطقي=${s.cursor[1]} المرئي=${visual} السطر=${JSON.stringify(cursorLine())}`;
}

const LEFT = "\x1b[D";
const CTRL_U = "\x05\x15";        // Ctrl+E ثم Ctrl+U: يمسح السطر كله (Ctrl+U وحده يمسح ما قبل المؤشر فقط)

async function clear() {
  await send(CTRL_U + "clear\r");
  await sleep(400);
}

type Case = [name: string, body: () => Promise<string | void>];

const cases: Case[] = [
  ["6 سطر الصدفة (باروت) كما ترسمه الصدفة نفسها", async () => {
    await waitFor("ظهور سطر الصدفة", () => screenText().trim().length > 0, 15000);
    await sleep(800);
    await shot("06-prompt");
    return JSON.stringify(screenText().trim().split("\n").slice(-2));
  }],

  ["مفاتيح: Tab والأسهم والسجل و Ctrl+C و Ctrl+L (ضغطات حقيقية)", async () => {
    const out: string[] = [];
    await send("ech");
    await key("Tab");
    await sleep(300);
    out.push(`Tab: ${/\$echo$/.test(cursorLine().trimEnd()) ? "يكمل" : `لم يكمل (${JSON.stringify(cursorLine())})`}`);
    await send(CTRL_U + "echo tab-ok");
    await key("Enter");
    await waitText(/^tab-ok$/m);
    await key("ArrowUp");
    await sleep(200);
    out.push(`السهم لأعلى (السجل): ${/echo tab-ok$/.test(cursorLine()) ? "يعمل" : "لا يعمل"}`);
    await key("ArrowLeft");
    await key("ArrowLeft");
    const col = hooks().snapshot()!.cursor[1];
    await key("ArrowRight");
    out.push(`الأسهم يمين/يسار: ${hooks().snapshot()!.cursor[1] === col + 1 ? "تعمل" : "لا تعمل"}`);
    await key("c", { ctrlKey: true, code: "KeyC" });
    await sleep(200);
    await send("sleep 30\r");
    await sleep(500);
    await key("c", { ctrlKey: true, code: "KeyC" });
    await sleep(400);
    out.push(`Ctrl+C يقطع sleep: ${/\^C/.test(screenText()) && !/sleep 30\s*$/.test(screenText().trimEnd()) ? "يعمل" : "لا يعمل"}`);
    await key("l", { ctrlKey: true, code: "KeyL" });
    await sleep(400);
    out.push(`Ctrl+L يمسح: ${!/tab-ok/.test(screenText()) ? "يعمل" : "لا يعمل"}`);
    return out.join(" | ");
  }],

  ["1 ناتج عربي من برنامج ميم", async () => {
    await send(". ./env.sh\r");
    await clear();
    await send("mim عربي.م\r");
    await waitText(/بالعالم/, 20000);
    await shot("01-arabic-output");
  }],

  ["2 عربي وإنجليزي وأرقام في سطر واحد", async () => {
    await clear();
    await send("mim مختلط.م\r");
    await waitText(/print/, 20000);
    await shot("02-mixed-output");
  }],

  ["3 كتابة عربية في سطر الأوامر: موضع المؤشر، الأسهم، الحذف", async () => {
    const log: string[] = [];
    const step = async (name: string, label: string) => {
      await sleep(250);
      log.push(`${label}: ${cursorWhere()}`);
      await shot(name);
    };
    await clear();
    await send("echo مرحبا");
    await step("03a-typed-arabic", "بعد كتابة «echo مرحبا»");
    await send(LEFT + LEFT);
    await step("03b-left-twice", "بعد سهمين لليسار (منطقياً: قبل «با»)");
    await send("س");
    await step("03c-insert-middle", "بعد إدراج «س» في الموضع");
    await send("\x7f");
    await step("03d-backspace", "بعد Backspace");
    await send(CTRL_U + "echo abc مرحبا بكم def 123");
    await step("03e-mixed-typed", "سطر مختلط، المؤشر في آخره");
    await send(LEFT.repeat(8));
    await step("03f-mixed-after-arabic", "بعد 8 أسهم (منطقياً: بعد «بكم» مباشرة)");
    await send(LEFT.repeat(2));
    await step("03g-mixed-inside-arabic", "بعد سهمين آخرين (داخل «بكم»)");
    await send("X");
    await step("03h-mixed-insert-latin", "بعد إدراج X لاتينية داخل الكلمة العربية");
    await send(CTRL_U);
    for (const line of log) await report(`NOTE 3 ${line}`);
  }],

  ["4 برنامج ميم يقرأ إدخالاً تفاعلياً", async () => {
    await clear();
    await send("mim قراءة.م\r");
    await waitText(/اسمك/, 20000);
    await shot("04a-read-prompt");
    await send("أحمد");
    await sleep(300);
    await report(`NOTE 4 أثناء الكتابة: ${cursorWhere()}`);
    await shot("04b-read-typing");
    await send("\r");
    await waitText(/تم/, 10000);
    await shot("04c-read-done");
  }],

  ["5 التحديد والنسخ من سطر عربي ثم اللصق (فأرة ومفاتيح حقيقية عبر XTEST)", async () => {
    await clear();
    await send("mim مختلط.م\r");
    await waitText(/print/, 20000);
    const expected = "العدد 42 من items يساوي 3.14 تقريبا";
    const clean = (t: string) => t.replace(/\u200F/g, "").replace(/\u00A0/g, " ").trimEnd();
    const row = await waitFor("رسم سطر الناتج", () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="dom-terminal"] .trow')].find((r) => r.textContent!.includes("items")));
    await sleep(300);
    const box = row.querySelector<HTMLElement>(".trun")!.getBoundingClientRect();
    const y = Math.round(box.top + box.height / 2);
    // سحب بالفأرة على السطر كله (من أقصى يساره المرئي إلى أقصى يمينه)
    await report(`XDRAG ${Math.round(box.left + 1)} ${y} ${Math.round(box.right - 1)} ${y}`);
    await sleep(1500);
    const whole = clean(window.getSelection()!.toString());
    await shot("05a-drag-whole-line");
    const copyState = () => JSON.stringify((window as unknown as Record<string, unknown>).__copyResult ?? null);
    await report("XKEY ctrl+shift+c");
    await sleep(900);
    await report("XCLIP whole-ctrl-shift-c");
    await sleep(500);
    await report(`NOTE 5 بعد Ctrl+Shift+C: ${copyState()}`);
    await report("XKEY ctrl+Insert");
    await sleep(900);
    await report("XCLIP whole");
    await sleep(500);
    await report(`NOTE 5 بعد Ctrl+Insert: ${copyState()}`);
    // سحب جزئي: من 30% من عرض السطر المرئي إلى 72% (يعبر حدود العربي واللاتيني والأرقام)
    window.getSelection()!.removeAllRanges();          // (السحب من داخل تحديد قائم يبدأ «سحب وإفلات» لا تحديداً جديداً)
    await report(`XDRAG ${Math.round(box.left + box.width * 0.3)} ${y} ${Math.round(box.left + box.width * 0.72)} ${y}`);
    await sleep(1500);
    const part = clean(window.getSelection()!.toString());
    await shot("05b-drag-part");
    await report("XKEY ctrl+Insert");
    await sleep(900);
    await report("XCLIP part");
    await sleep(500);
    window.getSelection()!.removeAllRanges();
    // اللصق في سطر الأوامر بـ Ctrl+Shift+V حقيقية (الحافظة فيها الجزء المنسوخ)
    document.querySelector<HTMLTextAreaElement>('[data-testid="dom-terminal-input"]')!.focus();
    await send("echo '");
    await sleep(200);
    await report("XKEY ctrl+shift+v");
    await sleep(1200);
    const afterPaste = cursorLine();
    await send("'");
    await sleep(300);
    await shot("05c-pasted");
    await send("\r");
    await sleep(400);
    // لصق النظام (Shift+Insert): حدث paste على حقل الإدخال، بلا واجهة الحافظة
    await send("echo \"");
    await report("XKEY shift+Insert");
    await sleep(1000);
    const afterInsert = cursorLine();
    await send("\"\r");
    await sleep(400);
    await report(`NOTE 5 بعد Shift+Insert: ${JSON.stringify(afterInsert)}`);
    const denied = (window as unknown as Record<string, unknown>).__pasteDenied === true;
    const xterm = (window as unknown as { __xterm?: { selectAll(): void; getSelection(): string; clearSelection(): void } }).__xterm;
    xterm?.selectAll();
    const xtermText = xterm?.getSelection() ?? "";
    xterm?.clearSelection();
    return `السحب على السطر كله: ${whole === expected ? "النص بترتيبه المنطقي" : `مختلف: ${JSON.stringify(whole)}`} | ` +
      `السحب الجزئي أعطى ${JSON.stringify(part)} | بعد اللصق: ${JSON.stringify(afterPaste)}${denied ? " (قراءة الحافظة مرفوضة)" : ""} | ` +
      `xterm.js (selectAll): ${xtermText.includes(expected) ? "منطقي أيضاً" : "مختلف"}`;
  }],

  ["7 vim و nano و htop", async () => {
    await clear();
    await send("vim -u NONE عربي.م\r");
    await sleep(1200);
    await send("oسطر جديد hello 123\x1b");
    await sleep(400);
    await shot("07a-vim");
    const alt = hooks().snapshot()!.alternate;
    // ما الذي يرسله vim فعلاً للحروف العربية؟ (رموز السطر الأول)
    const first = rowText(hooks().snapshot()!, 0).trimEnd();
    await report(`NOTE 7 vim السطر الأول: ${JSON.stringify(first)} رموزه: ${[...first].slice(0, 8).map((c) => "U+" + c.codePointAt(0)!.toString(16).toUpperCase()).join(" ")}`);
    await send(":q!\r");
    await sleep(600);
    // vim مع termbidi: يترك الوصل والاتجاه للطرفية بدل أن يرسل أشكال العرض بنفسه
    await send("vim -u NONE -c 'set termbidi' عربي.م\r");
    await sleep(1200);
    await send("oسطر جديد hello 123\x1b");
    await sleep(400);
    await shot("07a2-vim-termbidi");
    await send(":q!\r");
    await sleep(600);
    await send("nano عربي.م\r");
    await sleep(1200);
    await shot("07b-nano");
    await send("\x18");
    await sleep(600);
    await send("htop\r");
    await sleep(2500);
    await shot("07c-htop");
    await send("q");
    await sleep(600);
    return `الشاشة البديلة في vim: ${alt ? "نعم" : "لا"}`;
  }],

  ["8 أسطر طويلة تلتف، وتغيير حجم النافذة أثناء التشغيل", async () => {
    await clear();
    await send("printf 'كلمة عربية طويلة word %.0s' {1..14}; echo\r");
    await sleep(700);
    await send("printf 'abcdefghij%.0s' {1..25}; echo\r");
    await sleep(700);
    const before = hooks().snapshot()!;
    await shot("08a-wrapped");
    await report("RESIZE 1000 560");
    await sleep(2200);
    const after = hooks().snapshot()!;
    await shot("08b-resized-smaller");
    await send("htop\r");
    await sleep(2000);
    await report("RESIZE 1340 730");
    await sleep(2500);
    await shot("08c-htop-resized-back");
    const htop = hooks().snapshot()!;
    await send("q");
    await sleep(600);
    return `${before.cols}×${before.rows} ← ${after.cols}×${after.rows} ← ${htop.cols}×${htop.rows} (htop أثناء التغيير)`;
  }],

  ["9 زمن وصول الإدخال، وطباعة 100 ألف سطر", async () => {
    await clear();
    // زمن الذهاب والعودة: حرف يُكتب إلى الـ PTY ← صدى الصدفة ← لقطة ← رسم
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const col = hooks().snapshot()!.cursor[1];
      const t0 = performance.now();
      await send("a");
      await waitFor("صدى الحرف", () => hooks().snapshot()!.cursor[1] > col, 3000);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      times.push(performance.now() - t0);
      await sleep(30);
    }
    times.sort((a, b) => a - b);
    const avg = times.reduce((a, b) => a + b, 0) / times.length;
    await send(CTRL_U);
    await sleep(200);
    // طوفان: أقصى تأخر لحلقة أحداث الواجهة أثناء seq
    let worst = 0;
    let running = true;
    void (async () => {
      while (running) {
        const t = performance.now();
        await sleep(20);
        worst = Math.max(worst, performance.now() - t - 20);
      }
    })();
    const frames0 = hooks().frames();
    const t0 = performance.now();
    await send("seq 1 100000; echo flood-done\r");
    await waitText(/^flood-done$/m, 120000);
    const took = performance.now() - t0;
    running = false;
    await shot("09-flood");
    return `الإدخال: متوسط ${avg.toFixed(1)}ms، وسيط ${times[20].toFixed(1)}ms، أقصى ${times[39].toFixed(1)}ms | ` +
      `seq 1 100000: ${(took / 1000).toFixed(2)} ث، ${hooks().frames() - frames0} لقطة، أقصى تجمّد للواجهة ${worst.toFixed(0)}ms`;
  }],

  ["Ctrl+D ينهي الصدفة", async () => {
    await clear();
    await key("d", { ctrlKey: true, code: "KeyD" });
    await waitFor("انتهاء الصدفة", () => hooks().exited(), 5000);
    await shot("10-exited");
  }],
];

export async function runSpike() {
  await waitFor("فتح الطرفية", () => hooks()?.id(), 20000);
  await report(`START ${new Date().toISOString()}`);
  await sleep(1500);
  for (const [name, body] of cases) {
    try {
      const note = await body();
      await report(`RAN ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      await report(`ERROR ${name} — ${(err as Error).message} | الشاشة: ${JSON.stringify(screenText().slice(-300))}`);
      await shot(`error-${name.slice(0, 1)}`);
    }
  }
  await report("DONE");
}
