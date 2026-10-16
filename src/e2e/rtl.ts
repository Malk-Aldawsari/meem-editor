// الوضع اليميني للطرفية: الحالات الثماني بلقطة لكل حالة، مع فحص الترتيب المرئي من مواضع الحروف في الصفحة.
// تُشغَّل ضمن السيناريو الكامل، أو وحدها بـ tests/e2e/run.sh --rtl
import { Test, check, clear, cursorLine, key, q, report, screenText, send, shot, showTerminal, sleep, term, waitFor } from "./terminal";

const LEFT = "\x1b[D";
const KILL = "\x05\x15";
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-testid="terminal-view"] .trow')];
const rowWith = (text: string) => {
  const found = rows().filter((r) => r.textContent!.includes(text));
  check(found.length > 0, `لا سطر فيه ${JSON.stringify(text)}`);
  return found[found.length - 1];
};
/** الحد الأيسر والأيمن المرئيان للحرف رقم index من نص السطر. */
function charBox(row: HTMLElement, index: number): DOMRect {
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let left = index;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length;
    if (left < length) {
      const range = document.createRange();
      range.setStart(node, left);
      range.setEnd(node, left + 1);
      return range.getBoundingClientRect();
    }
    left -= length;
  }
  throw new Error(`لا حرف رقم ${index} في ${JSON.stringify(row.textContent)}`);
}
/** موضع أول حرف من needle في السطر (مرئياً). */
const boxOf = (row: HTMLElement, needle: string, offset = 0) => {
  const at = row.textContent!.lastIndexOf(needle);
  check(at >= 0, `لا ${JSON.stringify(needle)} في ${JSON.stringify(row.textContent)}`);
  return charBox(row, at + offset);
};
/** النص needle معروض من اليسار إلى اليمين متصلاً (كل حرف يمين سابقه). */
function checkLtr(row: HTMLElement, needle: string) {
  for (let i = 1; i < needle.length; i++) {
    const a = boxOf(row, needle, i - 1);
    const b = boxOf(row, needle, i);
    check(b.left >= a.left + 1 && b.left <= a.right + 1, `«${needle}» ليس متصلاً يساراً-يميناً عند الحرف ${i} («${needle[i]}»)`);
  }
}
const cursorBox = () => document.querySelector<HTMLElement>('[data-testid="terminal-view"] .tcur')!.getBoundingClientRect();
const cellWidth = () => document.querySelector<HTMLElement>(".tprobe")!.getBoundingClientRect().width / 20;
const promptRow = () => rows().find((r) => r.querySelector(".tcur"))!;

export const rtlTests: Test[] = [
  ["يميني 1: سطر الصدفة (باروت) من اليمين، صناديقه مقلوبة والمسار واسم المستخدم سليمان", async () => {
    await showTerminal();
    // مجلد قصير الاسم فيه عربي، كي يُرى السطر كاملاً
    await send(KILL + "mkdir -p /tmp/ميم && cp مختلط.م /tmp/ميم/ && cd /tmp/ميم\r");
    await sleep(600);
    await clear();
    await shot("r1-prompt");
    const row = promptRow();
    check(getComputedStyle(row).direction === "rtl", "سطر الصدفة ليس يمين-يسار");
    const view = q("terminal-view")!.querySelector(".tscreen")!.getBoundingClientRect();
    check(view.right - charBox(row, 0).right < cellWidth() * 1.5, "أول السطر ليس عند الحافة اليمنى");
    const top = rows().find((r) => r.textContent!.includes("/tmp/ميم"));
    if (!top) return `سطر الصدفة ليس سطر باروت: ${JSON.stringify(screenText().trim())}`;
    checkLtr(top, "/tmp/");
    check(boxOf(top, "/tmp/ميم").left < boxOf(top, "ميم").left, "المسار: الشرطة الأولى ليست في أوله");
    const user = /[a-z]+@[a-z]+/.exec(top.textContent!)?.[0];
    if (user) checkLtr(top, user);
    const flipped = [...top.querySelectorAll<HTMLElement>(".tflip")];
    check(flipped.length > 0 && flipped.every((f) => getComputedStyle(f).transform !== "none"), "رموز الصناديق لم تُقلب");
    check(top.textContent!.startsWith("┌"), `نص الصفحة تغيّر: ${top.textContent}`);
  }],

  ["يميني 2: كتابة إنجليزية، المؤشر عند موضع الحرف الجديد، وناتج ls بمساراته سليمة", async () => {
    await clear();
    const typed = "echo hello world; ls -la /usr";
    await send(typed);
    await shot("r2a-english-typing");
    let row = promptRow();
    checkLtr(row, typed);
    const lastChar = boxOf(row, typed, typed.length - 1);
    let cur = cursorBox();
    check(Math.abs(cur.left - lastChar.right) < 1.5, `المؤشر ليس بعد آخر حرف مباشرة: ${cur.left} مقابل ${lastChar.right}`);
    // المؤشر ثابت في مكانه، والحرف الجديد يظهر ملاصقاً له من يساره (النص يمتد يساراً)
    await send("x");
    await sleep(250);
    row = promptRow();
    const added = boxOf(row, typed + "x", typed.length);
    check(Math.abs(added.right - cur.left) < 1.5 && Math.abs(cursorBox().left - cur.left) < 1.5, `الحرف الجديد ليس ملاصقاً للمؤشر: ${added.right} و ${cursorBox().left} مقابل ${cur.left}`);
    await send("\x7f" + LEFT.repeat(5));
    await shot("r2b-english-midline");
    cur = cursorBox();
    const under = boxOf(promptRow(), " /usr");
    check(Math.abs(cur.left - under.left) < 1.5, "المؤشر وسط السطر ليس على خانته");
    await send(KILL + "ls -d /usr/*\r");
    await waitFor("ناتج ls", () => /\/usr\/bin/.test(screenText()));
    await sleep(300);
    await shot("r2c-english-output");
    checkLtr(rowWith("ls -d /usr/*"), "ls -d /usr/*");
    const out = rows().filter((r) => /^\s*\/usr\/\w+/.test(r.textContent!));
    check(out.length > 0, "لا أسطر ناتج");
    for (const r of out) checkLtr(r, r.textContent!.trim().split(/\s+/)[0]);
    // الأسطر اليسارية المتتالية كتلة واحدة: بداياتها متحاذية
    const lefts = out.map((r) => Math.round(charBox(r, 0).left));
    check(new Set(lefts).size === 1, `بدايات أسطر الناتج غير متحاذية: ${lefts}`);
  }],

  ["يميني 3 و 4 و 7: كتابة عربية ومختلطة، والتحرير وسط السطر بالأسهم", async () => {
    await clear();
    await send("echo مرحبا بالعالم");
    await shot("r3-arabic-typing");
    let row = promptRow();
    let cur = cursorBox();
    const lastLetter = boxOf(row, "بالعالم", 6);
    check(cur.right <= lastLetter.left + 1.5, "المؤشر ليس يسار آخر حرف عربي");
    check(boxOf(row, "echo").left > boxOf(row, "مرحبا").left, "العربي ليس يسار echo");
    await send(KILL + "echo abc مرحبا بكم def 123");
    await shot("r4-mixed-typing");
    row = promptRow();
    checkLtr(row, "echo abc");
    checkLtr(row, "def 123");
    check(boxOf(row, "echo").left > boxOf(row, "مرحبا").left && boxOf(row, "مرحبا").left > boxOf(row, "def").left, "ترتيب المقاطع ليس من اليمين");
    cur = cursorBox();
    check(Math.abs(cur.left - boxOf(row, "123", 2).right) < 1.5, "المؤشر ليس بعد 123");
    await send(LEFT.repeat(8));
    await shot("r7a-after-arabic");
    await send(LEFT.repeat(2));
    await shot("r7b-inside-arabic");
    check(document.querySelector('[data-testid="terminal-view"] .tcur')!.textContent === "ك", "المؤشر ليس على الكاف");
    await send("س");
    await sleep(250);
    check(/بسكم def 123$/.test(cursorLine()), `الإدراج: ${cursorLine()}`);
    await shot("r7c-inserted");
    await send(KILL);
  }],

  ["يميني 5 و 6: ناتج ميم، وسطر طويل يلتف", async () => {
    await clear();
    await send("meem مختلط.م\r");
    await waitFor("ناتج ميم", () => /print/.test(screenText()), 20000);
    await sleep(300);
    await shot("r5-meem-output");
    const row = rowWith("items");
    check(row.textContent === "العدد 42 من items يساوي 3.14 تقريبا", `نص السطر: ${row.textContent}`);
    check(boxOf(row, "العدد").left > boxOf(row, "items").left && boxOf(row, "items").left > boxOf(row, "تقريبا").left, "ترتيب السطر المختلط");
    await clear();
    await send("printf 'كلمة عربية طويلة word %.0s' {1..9}; echo; printf 'abcdefghij%.0s' {1..17}; echo\r");
    await sleep(800);
    await shot("r6-wrapped");
    const width = q("terminal-view")!.querySelector(".tscreen")!.getBoundingClientRect().width;
    for (const r of rows()) check(r.scrollWidth <= width + 2, `سطر أعرض من الطرفية: ${r.textContent!.slice(0, 30)}`);
  }],

  ["يميني 8: الشاشة البديلة (htop) تبقى شبكة يسارية", async () => {
    await clear();
    await send("htop\r");
    await waitFor("الشاشة البديلة", () => term().screen()?.alternate, 8000);
    await sleep(1200);
    await shot("r8-htop");
    check(!document.querySelector('[data-testid="terminal-view"] .trow-rtl'), "الشاشة البديلة عُرضت يمينية");
    check(document.querySelector('[data-testid="terminal-view"] .trun'), "الشاشة البديلة بلا شبكة");
    await send("q");
    await waitFor("العودة للشاشة العادية", () => !term().screen()?.alternate, 5000);
    await sleep(300);
    check(document.querySelector('[data-testid="terminal-view"] .trow-rtl'), "الشاشة العادية لم تعد يمينية");
  }],

  ["يميني: التحديد والنسخ يعيدان الأحرف الأصلية (الصناديق غير مقلوبة)، والبحث والروابط تعمل", async () => {
    await clear();
    await send("printf '\\342\\224\\214\\342\\224\\200[ab]\\342\\224\\200\\342\\225\\274 \\342\\206\\222 /usr/bin\\n'\r");
    const row = await waitFor("سطر الصناديق", () => rows().find((r) => r.textContent === "┌─[ab]─╼ → /usr/bin"));
    const range = document.createRange();
    range.selectNodeContents(row);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    check(selection.toString() === "┌─[ab]─╼ → /usr/bin", `التحديد: ${selection.toString()}`);
    await shot("r9-selected-boxes");
    q("terminal-view")!.dispatchEvent(new KeyboardEvent("keydown", { key: "C", code: "KeyC", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await sleep(500);
    selection.removeAllRanges();
    q("terminal-input")!.focus();
    await send("echo '");
    q("terminal-view")!.dispatchEvent(new KeyboardEvent("keydown", { key: "V", code: "KeyV", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await waitFor("اللصق", () => cursorLine().endsWith("echo '┌─[ab]─╼ → /usr/bin"), 4000);
    await send(KILL);
    // رابط موضع يقطعه حدّ بين قطعتين (اسم الملف جزيرة والأرقام بعده): يبقى رابطاً بالبيانات نفسها
    await send("echo 'خطأ في main.م:4:6 هنا'\r");
    await waitFor("الرابط", () => [...document.querySelectorAll<HTMLElement>(".tlink")].some((l) => l.dataset.file === "main.م" && l.dataset.line === "4" && l.dataset.column === "6"), 4000);
    const linked = [...document.querySelectorAll<HTMLElement>(".tlink")].filter((l) => l.dataset.file === "main.م").map((l) => l.textContent).join("");
    check(linked.includes("main.م:4:6"), `نص الرابط: ${linked}`);
    await send(`cd ${JSON.stringify(import.meta.env.VITE_E2E_PROJECT)}\r`);
    await clear();
  }],

  ["يميني 9: فراغ مرئي بعد علامة المحث الملتصقة (محث باروت)، والمؤشر لا يتحرك عند أول حرف", async () => {
    await clear();
    const cw = cellWidth();
    let row = promptRow();
    if (!/\$$/.test(cursorLine())) return `المحث ليس «$» ملتصقة: ${JSON.stringify(cursorLine())}`;
    const sign = boxOf(row, "$");
    const empty = cursorBox();
    check(sign.left - empty.right >= cw * 0.8, `لا فراغ بين «$» والمؤشر: ${sign.left - empty.right}`);
    await shot("r10a-prompt-gap-empty");
    await send("ls");
    await sleep(250);
    row = promptRow();
    check(cursorLine().endsWith("$ls"), `نص السطر تغيّر: ${cursorLine()}`);
    check(boxOf(row, "$").left - boxOf(row, "$ls", 2).right >= cw * 1.8, "لا فراغ بين «$» وما كُتب (بعد المؤشر)");
    check(Math.abs(cursorBox().left - empty.left) < 1.5, `المؤشر تحرك عند أول حرف: ${cursorBox().left} مقابل ${empty.left}`);
    await shot("r10b-prompt-gap-latin");
    await send(KILL + "مرحبا");
    await sleep(250);
    row = promptRow();
    check(boxOf(row, "$").left - boxOf(row, "مرحبا").right >= cw * 0.8, "لا فراغ بين «$» والعربي");
    await shot("r10c-prompt-gap-arabic");
    await send(KILL);
  }],

  ["يميني 10: مؤشر ثانوي يدل على موضع الحرف العربي التالي بعد لاتيني وفراغ، ولا قفزة من العربي إلى اللاتيني", async () => {
    await clear();
    const cw = cellWidth();
    const second = () => document.querySelector<HTMLElement>('[data-testid="terminal-view"] .tcur2');
    q("terminal-input")!.focus();          // المؤشر الثانوي يُرسم والطرفية هي المركَّز عليها
    await send("echo");
    await sleep(250);
    check(!second(), "مؤشر ثانوي والحرف التالي ملتصق بكلمة لاتينية");
    await send(" ");
    const ghostEl = await waitFor("المؤشر الثانوي", second, 3000);
    // نافذة المحرر ليست النشطة (أحد يعمل على الجهاز): المؤشر الثانوي لا يُرسم بلا تركيز، فلا يُقاس موضعه
    if (getComputedStyle(ghostEl).display === "none") {
      await send(KILL);
      return "النافذة غير نشطة أثناء الاختبار: وُجد المؤشر الثانوي في الصفحة ولم يُقَس موضعه";
    }
    const ghost = ghostEl.getBoundingClientRect();
    let row = promptRow();
    check(ghost.left < boxOf(row, "echo").left && cursorBox().left > boxOf(row, "echo", 3).right, "موضعا المؤشرين");
    check(promptRow().textContent!.replace(/[‏ ]/g, "").trimEnd().endsWith("echo"), "المؤشر الثانوي أضاف نصاً");
    await shot("r11a-split-caret");
    await send("م");
    await sleep(250);
    row = promptRow();
    check(!second(), "بقي المؤشر الثانوي بعد كتابة العربي");
    const letter = boxOf(row, "م");
    check(Math.abs(letter.right - ghost.left) < cw * 1.6, `الحرف العربي لم يظهر عند المؤشر الثانوي: ${letter.right} مقابل ${ghost.left}`);
    await shot("r11b-arabic-at-ghost");
    // من العربي إلى اللاتيني: المؤشر يبقى في مكانه
    await send(KILL + "echo مرحبا ");
    await sleep(250);
    const before = cursorBox().left;
    check(!second(), "مؤشر ثانوي بعد عربي");
    await send("a");
    await sleep(250);
    check(Math.abs(cursorBox().left - before) < 1.5, `قفز المؤشر من العربي إلى اللاتيني: ${cursorBox().left} مقابل ${before}`);
    await send(KILL);
  }],

  ["يميني 11: المحث الأيمن (RPROMPT في zsh) عند الحافة اليسرى، وسطر الإدخال يميني", async () => {
    const zsh = import.meta.env.VITE_E2E_ZSH as string | undefined;
    if (!zsh) return "zsh غير متاح (MCE_E2E_ZSH): لم تُجرَّب";
    await clear();
    await send(`${zsh}\r`);
    await waitFor("محث zsh", () => /@zsh .* % +\[\d\d:\d\d\]/.test(cursorLine()), 10000);
    await sleep(300);
    const cw = cellWidth();
    const view = q("terminal-view")!.querySelector(".tscreen")!.getBoundingClientRect();
    const time = () => /\[\d\d:\d\d\]/.exec(promptRow().textContent!)![0];
    const edges = () => ({ right: boxOf(promptRow(), time()).left - view.left, left: view.right - boxOf(promptRow(), "@zsh").right });
    check(edges().right < cw * 2.5, `المحث الأيمن ليس عند الحافة اليسرى: ${edges().right}`);
    check(edges().left < view.width / 2, "المحث ليس في الجهة اليمنى");
    checkLtr(promptRow(), time());
    await shot("r12a-zsh-rprompt");
    await send("echo hello");
    await sleep(300);
    let row = promptRow();
    checkLtr(row, "echo hello");
    check(edges().right < cw * 2.5, "المحث الأيمن تحرك عند الكتابة");
    check(Math.abs(cursorBox().left - boxOf(row, "hello", 4).right) < 1.5, "المؤشر ليس بعد آخر حرف");
    await shot("r12b-zsh-typing");
    await send(" مرحبا");
    await sleep(300);
    row = promptRow();
    check(boxOf(row, "مرحبا").left < boxOf(row, "echo").left && boxOf(row, "مرحبا").left > boxOf(row, time()).right, "العربي ليس بين الأمر والمحث الأيمن");
    check(edges().right < cw * 2.5 && row.scrollWidth <= view.width + 2, "المحث الأيمن أو عرض السطر");
    await shot("r12c-zsh-mixed");
    await send("\x15exit\r");
    await waitFor("العودة إلى bash", () => !/@zsh/.test(cursorLine()), 8000);
  }],

  ["يميني 12: تقارير الفأرة في الشاشة العادية تعطي عمود الحرف المنطقي", async () => {
    await clear();
    await send("echo 'abc مرحبا xyz'; echo hello; printf '\\033[?1000h\\033[?1006h'; cat -v\r");
    await waitFor("وضع الفأرة", () => term().screen()?.mouse === "cs", 5000);
    await sleep(300);
    const clickOn = async (text: string, needle: string, offset: number) => {
      const all = rows();
      const index = all.findIndex((r) => r.textContent === text);
      check(index >= 0, `لا سطر نصه ${text}`);
      const box = boxOf(all[index], needle, offset);
      const init = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, button: 0, bubbles: true, cancelable: true };
      q("terminal-view")!.dispatchEvent(new MouseEvent("mousedown", init));
      q("terminal-view")!.dispatchEvent(new MouseEvent("mouseup", init));
      const col = text.indexOf(needle) + offset + 1;
      await waitFor(`تقرير النقر على «${needle[offset]}» (العمود ${col})`, () => screenText().includes(`^[[<0;${col};${index + 1}M^[[<0;${col};${index + 1}m`), 4000);
    };
    try {
      await clickOn("abc مرحبا xyz", "abc", 1);       // في جزيرة يسارية
      await clickOn("abc مرحبا xyz", "مرحبا", 2);     // في النص العربي
      await clickOn("abc مرحبا xyz", "xyz", 2);       // الجزيرة الأخيرة (يسار السطر بصرياً)
      await clickOn("hello", "hello", 3);             // سطر يساري خالص (كتلة)
      await shot("r13-mouse-normal-screen");
    } finally {
      await key("c", { ctrlKey: true, code: "KeyC" });
    }
    await send("printf '\\033[?1000l\\033[?1006l'\r");
    await waitFor("إيقاف وضع الفأرة", () => term().screen()?.mouse === "", 5000);
    await clear();
  }],

  ["يميني: حذف المجلد المؤقت ‎/tmp/ميم الذي أنشأه «يميني 1»، والعودة إلى المشروع", async () => {
    await showTerminal();
    await send(KILL + `cd ${JSON.stringify(import.meta.env.VITE_E2E_PROJECT)} && rm -rf /tmp/ميم\r`);
    await sleep(500);
    await clear();
  }],
];

/** تشغيل هذه الحالات وحدها (tests/e2e/run.sh --rtl). */
export async function rtlOnly() {
  let failed = 0;
  for (const [name, body] of rtlTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      failed++;
      await report(`FAIL ${name} — ${(err as Error).message}`);
    }
  }
  await report(`NOTE يميني: فشل ${failed} من ${rtlTests.length}`);
  await report("DONE-NOMEEM");
}
