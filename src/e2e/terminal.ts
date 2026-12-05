// حالات الطرفية الحقيقية في سيناريو الاختبار: الحالات التسع من التجربة على اللوحة النهائية، ثم التبويبات
// والبحث والتكبير والفأرة ودورة الحياة. اللقطات يلتقطها السكربت الخارجي عند أسطر SHOT.
import { invoke } from "@tauri-apps/api/core";
import type { ScreenModel } from "../terminal/TerminalView";

interface TermHooks {
  id: () => number | null;
  screen: () => ScreenModel | null;
  tabs: () => { name: string; id: number | null; exit?: number | null }[];
  inputLog: () => { data: string; trusted: boolean }[];
}
export const term = () => (window as unknown as { __term: TermHooks }).__term;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const report = (line: string) => invoke("e2e_report", { line });
export const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
export const send = (data: string) => invoke("term_write", { id: term().id(), data });

export function check(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}
export async function waitFor<T>(what: string, probe: () => T | null | undefined | false, timeoutMs = 10000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = probe();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`انتهت مهلة انتظار: ${what} | الشاشة: ${JSON.stringify(screenText().slice(-250))}`);
    await sleep(25);
  }
}
const rowText = (s: ScreenModel, y: number) => (s.all[y]?.runs ?? []).map((r) => r.t).join("");
export const screenText = () => {
  const s = term()?.screen();
  return s ? Array.from({ length: s.rows }, (_, y) => rowText(s, y)).join("\n") : "";
};
export const cursorLine = () => {
  const s = term().screen()!;
  return rowText(s, s.cursor[0]);
};
export const waitText = (re: RegExp, timeoutMs = 10000) => waitFor(`النص ${re}`, () => re.test(screenText()), timeoutMs);
export async function shot(name: string) {
  await sleep(350);
  await report(`SHOT ${name}`);
  await sleep(1300);
}
export async function key(k: string, init: Partial<KeyboardEventInit> = {}) {
  q("terminal-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));
  await sleep(120);
}
/** أين رُسم المؤشر: عمود الشاشة المرئي (من يسار السطر بعرض الخلايا) مقابل عمود المؤشر المنطقي. */
function cursorWhere(): string {
  const s = term().screen()!;
  const cur = document.querySelector<HTMLElement>('[data-testid="terminal-view"] .tcur');
  const row = cur?.closest<HTMLElement>(".trow");
  const cw = document.querySelector<HTMLElement>(".tprobe")!.getBoundingClientRect().width / 20;
  const visual = cur && row ? Math.round(((cur.getBoundingClientRect().left - row.getBoundingClientRect().left) / cw) * 10) / 10 : NaN;
  return `المنطقي=${s.cursor[1]} المرئي=${visual} السطر=${JSON.stringify(cursorLine())}`;
}
const LEFT = "\x1b[D";
const KILL_LINE = "\x05\x15";        // Ctrl+E ثم Ctrl+U: يمسح السطر كله
export async function clear() {
  await send(KILL_LINE + "clear\r");
  await sleep(400);
}
/** الطرفية معروضة وصدفتها رسمت سطرها. */
export async function showTerminal() {
  await waitFor("ظهور الطرفية", () => q("terminal-view") && term()?.id() !== null && screenText().trim().length > 0, 20000);
  q("terminal-input")!.focus();
  await sleep(300);
}

/** يسأل الصدفة عن رمز خروج آخر أمر، ويصنّفه برموز المجمّع: 0 نجاح، 2 ترجمة، 3 تشغيل، 130 أوقفه المستخدم. */
export async function exitKind(warned = false): Promise<string> {
  await send("echo \"رمز=$?\"\r");
  const code = await waitFor("char exit", () => /^رمز=(\d+)$/m.exec(screenText())?.[1], 8000);
  return ({ "0": warned ? "warnings" : "ok", "1": "internal", "2": "compile", "3": "runtime", "130": "stopped" } as Record<string, string>)[code] ?? `code-${code}`;
}

export type Test = [name: string, body: () => Promise<string | void>];

export const terminalTests: Test[] = [
  ["طرفية 6: سطر الصدفة كما ترسمه الصدفة نفسها، في مجلد المشروع", async () => {
    await showTerminal();
    await sleep(600);
    await shot("t06-prompt");
    await send("pwd; echo $TERM $COLORTERM; locale charmap\r");
    await waitText(/xterm-256color truecolor/);
    await waitText(/UTF-8/);
    const project = import.meta.env.VITE_E2E_PROJECT as string;
    check(screenText().includes(project.slice(-20)), "الطرفية ليست في مجلد المشروع");
    return JSON.stringify(screenText().trim().split("\n")[0].slice(0, 40));
  }],

  ["طرفية: Tab والأسهم والسجل و Ctrl+C و Ctrl+L بضغطات مفاتيح", async () => {
    await clear();
    await send("ech");
    await key("Tab");
    await sleep(300);
    check(/echo ?$/.test(cursorLine()), `Tab لم يكمل: ${JSON.stringify(cursorLine())}`);
    await send(KILL_LINE + "echo tab-ok");
    await key("Enter");
    await waitText(/^tab-ok$/m);
    await key("ArrowUp");
    await sleep(200);
    check(/echo tab-ok$/.test(cursorLine()), "السجل بالسهم لأعلى لا يعمل");
    await key("c", { ctrlKey: true, code: "KeyC" });
    await send("sleep 30\r");
    await sleep(500);
    await key("c", { ctrlKey: true, code: "KeyC" });
    await sleep(400);
    check(/\^C/.test(screenText()), "Ctrl+C لم يقطع sleep");
    await key("l", { ctrlKey: true, code: "KeyL" });
    await sleep(400);
    check(!/tab-ok/.test(screenText()), "Ctrl+L لم يمسح");
  }],

  ["طرفية 1 و 2: ناتج عربي ومختلط من برنامج ميم", async () => {
    await clear();
    await send("meem arabic.me\r");
    await waitText(/بالعالم/, 20000);
    await shot("t01-arabic-output");
    await clear();
    await send("meem mixed.me\r");
    await waitText(/print/, 20000);
    await shot("t02-mixed-output");
    // الترتيب المنطقي محفوظ في البيانات، والسطر شبكة خلايا يسارية (منذ 0.6.0)
    const row = [...document.querySelectorAll<HTMLElement>('[data-testid="terminal-view"] .trow')].find((r) => r.textContent!.includes("items"))!;
    check(row.textContent === "العدد 42 من items يساوي 3.14 تقريبا", `str line: ${row.textContent}`);
    check(getComputedStyle(row).direction === "ltr", "السطر ليس شبكة يسارية");
  }],

  ["طرفية 3: كتابة عربية في سطر الأوامر، موضع المؤشر والأسهم والحذف", async () => {
    const log: string[] = [];
    const step = async (name: string, label: string) => {
      await sleep(250);
      log.push(`${label}: ${cursorWhere()}`);
      await shot(name);
    };
    await clear();
    await send("echo مرحبا");
    await step("t03a-typed-arabic", "بعد «echo مرحبا»");
    await send(LEFT + LEFT);
    await step("t03b-left-twice", "سهمان لليسار");
    await send("س");
    await sleep(200);
    check(/echo مرحسبا$/.test(cursorLine()), `alidraj in not mwdah: ${cursorLine()}`);
    await send("\x7f");
    await sleep(200);
    check(/echo مرحبا$/.test(cursorLine()), `remove in not mwdah: ${cursorLine()}`);
    await send(KILL_LINE + "echo abc مرحبا بكم def 123");
    await send(LEFT.repeat(8));
    await step("t03f-mixed-after-arabic", "بعد «بكم» مباشرة");
    await send(LEFT.repeat(2));
    await step("t03g-mixed-inside-arabic", "داخل «بكم»");
    await send(KILL_LINE);
    for (const line of log) await report(`NOTE ${line}`);
  }],

  ["طرفية 4: برنامج ميم يقرأ إدخالاً تفاعلياً", async () => {
    await clear();
    await send("meem reading.me\r");
    await waitText(/اسمك/, 20000);
    await shot("t04a-read-prompt");
    await send("أحمد");
    await sleep(300);
    await shot("t04b-read-typing");
    await send("\r");
    await waitText(/اهلا يا أحمد/, 10000);
  }],

  ["طرفية 5: تحديد بالفأرة ونسخ ولصق عبر حافظة النظام (أحداث حقيقية)", async () => {
    await clear();
    await send("meem mixed.me\r");
    await waitText(/print/, 20000);
    const expected = "العدد 42 من items يساوي 3.14 تقريبا";
    const row = await waitFor("رسم السطر", () =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="terminal-view"] .trow')].find((r) => r.textContent!.includes("items")));
    await sleep(300);
    const whole_ = document.createRange();
    whole_.selectNodeContents(row);
    const box = whole_.getBoundingClientRect();
    const y = Math.round(box.top + box.height / 2);
    await report(`XDRAG ${Math.round(box.left + 1)} ${y} ${Math.round(box.right - 1)} ${y}`);
    await sleep(1500);
    const whole = window.getSelection()!.toString().replace(/[‏ ]/g, "").trimEnd();
    check(whole === expected, `التحديد: ${JSON.stringify(whole)}`);
    await shot("t05a-selected");
    await report("XKEY ctrl+shift+c");
    await sleep(900);
    await report("XCLIP copied");
    await sleep(500);
    window.getSelection()!.removeAllRanges();
    q("terminal-input")!.focus();
    await send("echo '");
    await report("XKEY ctrl+shift+v");
    await sleep(1200);
    check(cursorLine().endsWith(`echo '${expected}`), `بعد Ctrl+Shift+V: ${JSON.stringify(cursorLine())}`);
    await send("' \"");
    await report("XKEY shift+Insert");
    await sleep(1200);
    check(cursorLine().endsWith(`"${expected}`), `بعد Shift+Insert: ${JSON.stringify(cursorLine())}`);
    await shot("t05c-pasted");
    await send(KILL_LINE);
  }],

  ["طرفية 7: vim (مع termbidi) و nano و htop و tmux", async () => {
    await clear();
    await send("vim -n -u NONE -c 'set termbidi' arabic.me\r");
    await waitFor("شاشة vim البديلة", () => term().screen()?.alternate, 8000);
    await send("oسطر جديد hello 123\x1b");
    await sleep(500);
    check(/سطر جديد hello 123/.test(screenText()), "str vim");
    await shot("t07a-vim-termbidi");
    await send(":q!\r");
    await waitFor("الخروج من vim", () => !term().screen()?.alternate, 8000);
    await send("nano arabic.me\r");
    await sleep(1200);
    await shot("t07b-nano");
    await send("\x18");
    await sleep(600);
    await send("htop\r");
    await sleep(2500);
    check(/PID/.test(screenText()) && /F10/.test(screenText()), "htop لم يرسم شاشته");
    await shot("t07c-htop");
    await send("q");
    await sleep(600);
    // tmux: جلسة داخل الطرفية، ناتج عربي فيها، ثم إغلاقها
    await send("tmux -f /dev/null new-session -s mce-e2e\r");
    await sleep(1500);
    await send("echo 'داخل tmux: مرحبا'\r");
    await waitText(/داخل tmux: مرحبا\n/, 8000);
    await shot("t07d-tmux");
    const inTmux = /\[mce-e2e\]|mce-e2e/.test(screenText());
    await send("exit\r");
    await sleep(900);
    check(inTmux, "شريط حالة tmux لم يظهر");
    await waitFor("العودة من tmux", () => /\[exited\]/.test(screenText()) || !term().screen()?.alternate, 6000);
  }],

  ["طرفية 8: التفاف، وتصغير النافذة يعيد اللفّ ولا يقصّ", async () => {
    await clear();
    // (المحتوى يبقى كله ظاهراً بعد التصغير، ليُعدّ من الشاشة: 176 خلية عربية و 150 لاتينية؛ ومن مجلد قصير
    // الاسم كي لا يلتف سطر الصدفة نفسه فيدفع المحتوى إلى السجل)
    await send("cd /tmp\r");
    await clear();
    await send("printf 'كلمة عربية طويلة word %.0s' {1..8}; echo\r");
    await sleep(700);
    await send("printf 'abcdefghij%.0s' {1..15}; echo\r");
    await sleep(700);
    const count = () => (screenText().replace(/\n/g, "").match(/abcdefghij/g) ?? []).length;
    const words = () => (screenText().replace(/\n/g, "").match(/word/g) ?? []).length;
    const before = term().screen()!;
    check(count() >= 15 && words() >= 8, `قبل التصغير: ${count()} / ${words()}`);
    await shot("t08a-wrapped");
    await report("RESIZE 1000 600");
    await waitFor("تغيّر عدد الأعمدة", () => term().screen()!.cols < before.cols, 8000);
    await sleep(900);
    const after = term().screen()!;
    // الحالة التي فشلت في التجربة: النص القديم يُعاد لفّه على العرض الجديد ولا يضيع منه شيء
    check(count() >= 15 && words() >= 8, `after altsghyr daa str: ${count()} from 15, ${words()} from 8 | ${JSON.stringify(screenText())}`);
    await shot("t08b-resized-reflowed");
    await send("htop\r");
    await sleep(1800);
    await report("RESIZE 1340 730");
    await waitFor("عودة الحجم", () => term().screen()!.cols === before.cols, 8000);
    await sleep(1200);
    check(/PID/.test(screenText()), "htop لم يعد الرسم بعد تغيير الحجم");
    await shot("t08c-htop-resized-back");
    await send("q");
    await sleep(600);
    await send("cd - > /dev/null\r");
    return `${before.cols}×${before.rows} ← ${after.cols}×${after.rows} ← ${term().screen()!.cols}×${term().screen()!.rows}`;
  }],

  ["طرفية 9: زمن وصول الإدخال، وطباعة 100 ألف سطر، والسجل والبحث فيه", async () => {
    await clear();
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const col = term().screen()!.cursor[1];
      const t0 = performance.now();
      await send("a");
      await waitFor("صدى الحرف", () => term().screen()!.cursor[1] > col, 3000);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      times.push(performance.now() - t0);
      await sleep(30);
    }
    times.sort((a, b) => a - b);
    await send(KILL_LINE);
    let worst = 0;
    let running = true;
    void (async () => {
      while (running) {
        const t = performance.now();
        await sleep(20);
        worst = Math.max(worst, performance.now() - t - 20);
      }
    })();
    const t0 = performance.now();
    await send("seq 1 100000; echo flood-done\r");
    await waitText(/^flood-done$/m, 120000);
    const took = performance.now() - t0;
    running = false;
    await shot("t09-flood");
    check(term().screen()!.history >= 9000, `السجل: ${term().screen()!.history}`);
    // البحث في السجل: سطر بعيد يُمرَّر إليه ويُميَّز
    q("term-search-toggle")!.click();
    const input = await waitFor("حقل البحث", () => q("term-search-input") as HTMLInputElement | null);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "95123");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(150);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor("نتيجة البحث", () => q("term-search-count")?.textContent === "1 of 1", 5000);
    await waitFor("تمييز النتيجة", () => document.querySelector(".tfound")?.textContent === "95123", 3000);
    check(term().screen()!.scrollback > 1000 && q("term-to-bottom"), "العرض لم يصعد في السجل");
    await shot("t09b-search");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    q("term-to-bottom")!.click();
    await waitFor("العودة لآخر المخرجات", () => term().screen()!.scrollback === 0, 3000);
    return `الإدخال: وسيط ${times[15].toFixed(0)}ms، أقصى ${times[29].toFixed(0)}ms | seq 1 100000: ${(took / 1000).toFixed(2)} ث، ` +
      `أقصى تجمّد للواجهة ${worst.toFixed(0)}ms`;
  }],

  ["طرفية: تقارير الفأرة للبرنامج الذي يطلبها (الشاشة البديلة: شبكة يسارية)", async () => {
    await clear();
    await send("printf '\\033[?1049h\\033[H\\033[?1000h\\033[?1006h'; cat -v\r");
    // الحالة في المرجع تسبق الرسم؛ معالج الفأرة يقرأ ما رُسم، فالانتظار على السمة المرسومة
    await waitFor("وضع الفأرة", () => q("terminal-view")?.dataset.mouse === "cs", 5000);
    const view = q("terminal-view")!.querySelector(".tscreen")!.getBoundingClientRect();
    const cw = document.querySelector<HTMLElement>(".tprobe")!.getBoundingClientRect().width / 20;
    const init = { clientX: view.left + cw * 10.5, clientY: view.top + 8, button: 0, bubbles: true, cancelable: true };
    q("terminal-view")!.dispatchEvent(new MouseEvent("mousedown", init));
    q("terminal-view")!.dispatchEvent(new MouseEvent("mouseup", init));
    try {
      await waitText(/\^\[\[<0;11;1M\^\[\[<0;11;1m/, 5000);
    } finally {
      await key("c", { ctrlKey: true, code: "KeyC" });       // cat لا يبقى يعمل إن فشل الاختبار
    }
    await send("printf '\\033[?1000l\\033[?1006l\\033[?1049l'\r");
    await waitFor("إيقاف وضع الفأرة", () => term().screen()?.mouse === "" && !term().screen()?.alternate, 5000);
  }],

  ["طرفية: تكبير الخط وتصغيره", async () => {
    const before = term().screen()!.cols;
    const size = () => parseFloat(getComputedStyle(q("terminal-view")!).fontSize);
    const px = size();
    q("term-zoom-in")!.click();
    q("term-zoom-in")!.click();
    await waitFor("تكبير", () => size() === px + 2 && term().screen()!.cols < before, 5000);
    q("term-zoom-out")!.click();
    q("term-zoom-out")!.click();
    await waitFor("تصغير", () => size() === px && term().screen()!.cols === before, 5000);
    const family = getComputedStyle(q("terminal-view")!).fontFamily;
    check(/DejaVu Sans Mono/.test(family), `سلسلة الخطوط: ${family}`);
    check(!document.querySelector(".term-warning"), "تحذير: الخط لا يناسب العربية");
    return `${px}px · ${family.slice(0, 60)}`;
  }],

  ["طرفية: سحب الفاصل يغيّر الحجم ويبلّغ الصدفة، تكبير واستعادة، اختصار الإظهار والإخفاء، وحفظ الحجم", async () => {
    // أشرطة الإشعارات (تقرير إصلاح سابق...) تأخذ من المساحة: تُغلق أولاً
    document.querySelectorAll<HTMLElement>(".notice .terminal-close").forEach((b) => b.click());
    await clear();
    let asked = 0;
    const rowsOf = async () => {
      // علامة فريدة لكل سؤال، كي لا يُقرأ جواب سؤال سابق ما زال على الشاشة
      const tag = `حجم${++asked}`;
      await send(KILL_LINE + `clear; echo "${tag}=$(stty size)"\r`);
      return Number(await waitFor("stty size", () => new RegExp(`^${tag}=(\\d+) \\d+$`, "m").exec(screenText())?.[1], 5000));
    };
    const panel = q("terminal-panel")!;
    const before = { rows: term().screen()!.rows, height: panel.getBoundingClientRect().height };
    check((await rowsOf()) === before.rows, "stty لا يطابق حجم اللوحة قبل السحب");
    // سحب الفاصل لأعلى 120 بكسل
    const splitter = q("term-splitter")!;
    const at = splitter.getBoundingClientRect();
    const point = (y: number) => ({ clientX: at.left + 200, clientY: y, bubbles: true, cancelable: true, button: 0 });
    splitter.dispatchEvent(new MouseEvent("mousedown", point(at.top + 2)));
    for (let step = 1; step <= 6; step++) window.dispatchEvent(new MouseEvent("mousemove", point(at.top + 2 - step * 20)));
    window.dispatchEvent(new MouseEvent("mouseup", point(at.top - 118)));
    await waitFor("ازدياد الأسطر", () => term().screen()!.rows > before.rows, 5000);
    const grown = term().screen()!.rows;
    check(Math.abs(panel.getBoundingClientRect().height - (before.height + 120)) < 9, `ارتفاع اللوحة ${panel.getBoundingClientRect().height}`);
    check((await rowsOf()) === grown, "الصدفة لم تُبلَّغ بالحجم الجديد (SIGWINCH)");
    await shot("t11-panel-resized");
    // الحجم محفوظ في الإعدادات (بين الجلسات)
    await sleep(400);
    const settings = await invoke<{ terminal_height: number }>("get_settings");
    check(Math.abs(settings.terminal_height - (before.height + 120)) < 9, `المحفوظ ${settings.terminal_height}`);
    // الحدّان: سحب إلى أقصى الأعلى والأسفل لا يتجاوزهما
    const drag = (toY: number) => {
      const r = q("term-splitter")!.getBoundingClientRect();
      q("term-splitter")!.dispatchEvent(new MouseEvent("mousedown", point(r.top + 2)));
      window.dispatchEvent(new MouseEvent("mousemove", point(toY)));
      window.dispatchEvent(new MouseEvent("mouseup", point(toY)));
    };
    drag(0);
    await sleep(400);
    check(q("header-file")!.getBoundingClientRect().bottom < panel.getBoundingClientRect().top - 100, "اللوحة غطّت المحرر كله");
    drag(5000);
    await sleep(400);
    check(panel.getBoundingClientRect().height >= 100 && term().screen()!.rows >= 2, "اللوحة صغرت دون حدّها الأدنى");
    // تكبير: اللوحة تأخذ كل المساحة، ثم استعادة
    q("term-maximize")!.click();
    await waitFor("تكبير اللوحة", () => term().screen()!.rows > grown + 3 && !q("term-splitter") && !document.querySelector(".editor-area:not([hidden])"), 5000);
    await shot("t12-panel-maximized");
    q("term-maximize")!.click();
    await waitFor("استعادة اللوحة", () => q("term-splitter") && term().screen()!.rows < grown, 5000);
    // الاختصار Ctrl+`: إخفاء ثم إظهار، والصدفة نفسها باقية
    const id = term().id();
    const toggle = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "`", code: "Backquote", ctrlKey: true, bubbles: true, cancelable: true }));
    toggle();
    await waitFor("إخفاء الطرفية", () => panel.hidden && !q("term-splitter"), 3000);
    check((await invoke<{ terminal_hidden: boolean }>("get_settings")).terminal_hidden, "الإخفاء لم يُحفظ");
    toggle();
    await waitFor("إظهار الطرفية", () => !panel.hidden && term().id() === id, 3000);
    // إعادة الحجم الأصلي
    drag(panel.getBoundingClientRect().bottom - before.height);
    await waitFor("عودة الحجم", () => term().screen()!.rows === before.rows, 5000);
    check(getComputedStyle(q("terminal-panel")!.querySelector(".term-tabs")!).direction === "ltr", "واجهة اللوحة ليست من اليسار");
    return `${before.rows} سطراً ← ${grown} بعد السحب`;
  }],

  ["طرفية: تبويبات (جديد، تسمية، إغلاق ينهي كل ما يعمل فيه)، وانتهاء الصدفة بنفسها", async () => {
    const first = term().id();
    q("term-new")!.click();
    await waitFor("تبويب ثانٍ", () => term().tabs().length === 2 && term().id() !== first && term().id() !== null && screenText().trim().length > 0, 15000);
    q("terminal-input")!.focus();
    // إعادة التسمية بنقرتين
    const tab = [...document.querySelectorAll<HTMLElement>('[data-testid="term-tab"]')][1];
    tab.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const rename = await waitFor("حقل التسمية", () => q("term-rename") as HTMLInputElement | null);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(rename, "تجارب");
    rename.dispatchEvent(new Event("input", { bubbles: true }));
    rename.blur();
    await waitFor("الاسم الجديد", () => term().tabs()[1].name === "تجارب");
    // برنامج في الواجهة ومهمة في الخلفية، ثم إغلاق التبويب: لا عمليات يتيمة
    await send("sleep 987 & sleep 986\r");
    await sleep(600);
    await report("PROCS before-close sleep 98[67]");
    await sleep(400);
    [...document.querySelectorAll<HTMLElement>('[data-testid="term-close"]')][1].click();
    await waitFor("إغلاق التبويب", () => term().tabs().length === 1 && term().id() === first);
    await sleep(900);
    await report("PROCS after-close sleep 98[67]");
    await sleep(400);
    // الصدفة تنتهي بنفسها: رسالة واضحة برمز الخروج، و Enter يعيد تشغيلها
    q("terminal-input")!.focus();
    await send(KILL_LINE + "exit 3\r");
    await waitFor("message anthaa alsdfa", () => q("term-exited")?.textContent?.includes("with exit code 3"), 8000);
    await shot("t10-shell-exited");
    await key("Enter");
    await waitFor("صدفة جديدة في التبويب نفسه", () => !q("term-exited") && term().id() !== first && term().id() !== null && screenText().trim().length > 0, 15000);
  }],

  ["طرفية: لا إدخال وصل الصدفة لم يرسله الاختبار (حرف «ل» الغامض)", async () => {
    // كل ما كتبه الاختبار ذهب مباشرة إلى الـ PTY أو بأحداث XTEST للاختصارات؛ حقل الإدخال يجب ألا يكون استقبل نصاً
    const typed = term().inputLog();
    await report(`NOTE إدخال وصل حقل الطرفية: ${typed.length ? JSON.stringify(typed) : "لا شيء"}`);
    check(typed.length === 0, `str wsl field alidkhal dwn an yrslh alakhtbar: ${JSON.stringify(typed)}`);
  }],
];
