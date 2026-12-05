// اتجاه الشيفرة في المحرر (tests/e2e/run.sh --bidi، على خادم العرض الافتراضي): الشيفرة إنجليزية من اليسار، والنص
// العربي داخل علامتي التنصيص أو في تعليق معزول (dir=auto) فيُقرأ من اليمين داخل مداه ولا يختلط بما حوله.
import type { EditorView } from "@codemirror/view";
import { Test, check, q, report, shot, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void>; view: () => EditorView | null }
const hooks = () => (window as unknown as { __mce: Hooks }).__mce;
const view = () => hooks().view()!;

/** أحرف عنصر (عدا الفراغات) مرتبةً من اليسار إلى اليمين كما تُرسم. */
function visualOrder(root: Element): string {
  const chars: { ch: string; x: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      chars.push({ ch: text[i], x: box.left + box.width / 2 });
    }
  }
  return chars.sort((a, b) => a.x - b.x).map((c) => c.ch).join("");
}

const rev = (s: string) => [...s.replace(/\s/g, "")].reverse().join("");

// السطر، وترتيب أحرفه المرئي المتوقع من اليسار إلى اليمين (بلا فراغات)
const CASES: [string, string][] = [
  ["x = 10-3", "x=10-3"],
  ['name = "مرحبا"', `name="${rev("مرحبا")}"`],
  // نصان عربيان حول عامل: كلٌّ في موضعه (لا يتبادلان)
  ['s = "مرحبا" + "عالم"', `s="${rev("مرحبا")}"+"${rev("عالم")}"`],
  ['print("العدد", 42)', `print("${rev("العدد")}",42)`],
  ["// تعليق عربي", `//${rev("تعليق عربي")}`],
  ["let list = [1, 2, 3]", "letlist=[1,2,3]"],
];

export const bidiTests: Test[] = [
  ["اتجاه الشيفرة: الشيفرة من اليسار، والنص العربي معزول في موضعه", async () => {
    await hooks().openFile("a.me");
    await waitFor("المحرر", () => hooks().view());
    // فتح ملف آخر يبدّل محرر التبويب بعد قليل: ننتظر حتى يستقر المحرر نفسه قبل الكتابة فيه
    let settled = view();
    for (let quiet = 0; quiet < 5;) {
      await sleep(200);
      if (hooks().view() === settled) quiet++;
      else { settled = view(); quiet = 0; }
    }
    const original = view().state.doc.toString();
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: `${CASES.map(([line]) => line).join("\n")}\n` }, selection: { anchor: 0 } });
    await waitFor("عزل النصوص", () => view().contentDOM.querySelectorAll(".cm-bidi-text").length >= 5, 5000);
    await sleep(300);
    check(getComputedStyle(view().contentDOM).direction === "ltr", "اتجاه المحرر ليس من اليسار");
    const lines = [...view().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const notes: string[] = [];
    CASES.forEach(([text, expected], i) => {
      const shown = visualOrder(lines[i]);
      check(lines[i].textContent === text, `السطر ${i + 1} تغيّر: ${lines[i].textContent}`);
      check(shown === expected, `«${text}»: الترتيب المرئي ${shown} والمتوقع ${expected}`);
      notes.push(`${text} ⇒ ${shown}`);
    });
    check([...lines[2].querySelectorAll(".cm-bidi-text")].every((el) => el.getAttribute("dir") === "auto"), "النص المعزول بلا dir=auto");
    check(!lines[0].querySelector(".cm-bidi-text") && !lines[5].querySelector(".cm-bidi-text"), "سطر بلا عربية فيه عزل");
    await shot("d1-code-direction");
    await sleep(2500);        // اللقطة تؤخذ من خارج التطبيق عبر الخادم الافتراضي: مهلة قبل تغيير النص
    // المؤشر يطابق الرسم في الجزء اليساري من السطر
    const first = view().state.doc.line(2);
    for (let offset = 0; offset < 4; offset++) {
      const a = view().coordsAtPos(first.from + offset, 1)!.left;
      const b = view().coordsAtPos(first.from + offset + 1, -1)!.left;
      check(b > a, `المؤشر عند ${offset}: ${a} ثم ${b}`);
    }
    view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: original } });
    return notes.join(" | ");
  }],
];

export async function bidiOnly() {
  for (const [name, body] of bidiTests) {
    try {
      const note = await body();
      await report(`PASS ${name}${note ? ` — ${note}` : ""}`);
    } catch (err) {
      await report(`FAIL ${name} — ${(err as Error)?.message ?? String(err)}`);
    }
  }
  void q;
  await report("DONE-NOMEEM");
}
