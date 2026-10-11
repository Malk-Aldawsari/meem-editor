// اتجاه الشيفرة في المحرر مقابل طريقة الموقع (tests/e2e/run.sh --bidi، على خادم العرض الافتراضي): لكل سطر يُبنى
// مرجع بقواعد الموقع نفسها (سطر من اليمين، وكل قطعة span معزولة، والسالب مع عدده span يساري) ويُقارن الترتيب
// المرئي لأحرفه بما يرسمه المحرر.
import { syntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import { BidiToken, isolatesOf } from "../language/bidi";
import { Test, check, q, report, shot, sleep, waitFor } from "./terminal";

interface Hooks { openFile: (name: string) => Promise<void>; view: () => EditorView | null; tables: () => { keywords: Map<string, unknown> } }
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

/** سطر مرجعي بقواعد الموقع (site.css و ec-bidi.mjs)، أو بلا عزل إن isolated = false. */
function reference(lineNumber: number, isolated: boolean): HTMLElement {
  const state = view().state;
  const line = state.doc.line(lineNumber);
  const tokens: BidiToken[] = [];
  syntaxTree(state).iterate({
    from: line.from, to: line.to,
    enter: (node) => {
      if (node.node.firstChild) return;
      const from = Math.max(node.from, line.from);
      const to = Math.min(node.to, line.to);
      if (to > from) tokens.push({ from, to, text: state.doc.sliceString(from, to), operator: /Operator/.test(node.name), number: /Number/.test(node.name) });
    },
  });
  const el = document.createElement("div");
  const like = getComputedStyle(view().contentDOM.querySelector(".cm-line")!);
  el.style.cssText = `position:fixed;top:0;left:0;width:900px;visibility:hidden;direction:rtl;text-align:right;white-space:pre;font:${like.font}`;
  let at = line.from;
  for (const iso of isolatesOf(tokens, line.text, line.from, new Set(hooks().tables().keywords.keys()))) {
    if (iso.from > at) el.append(state.doc.sliceString(at, iso.from));
    const span = document.createElement("span");
    if (isolated) span.style.cssText = iso.ltr ? "unicode-bidi:isolate;direction:ltr" : "unicode-bidi:isolate";
    span.textContent = state.doc.sliceString(iso.from, iso.to);
    el.append(span);
    at = iso.to;
  }
  if (at < line.to) el.append(state.doc.sliceString(at, line.to));
  document.body.append(el);
  return el;
}

// السطر، وترتيب أحرفه المرئي المتوقع من اليسار إلى اليمين (بلا فراغات) حين تُعزل القطع
const CASES: [string, string][] = [
  ["س = 10-3", "3-10=س"],
  ["س+1", "1+س"],
  ["ا<=ب", "ب=<ا"],
  ['ن = "نص عربي داخل اقتباس"', ""],
  ["س = -5", "-5=س"],
  ["ق = [1, 2, 3]", "]3,2,1[=ق"],
  ["ق=[1,2,3]", "]3,2,1[=ق"],
  ["اطبع(س - 1, 3.14)", ""],
  // بلا حرف عربي قبل العدد: خوارزمية الاتجاه وحدها تعدّ «10-3» عدداً لاتينياً واحداً وترسمه من اليسار
  ["10-3", "3-10"],
  ["x = 10-3", "3-10=x"],
];

export const bidiTests: Test[] = [
  ["اتجاه الشيفرة: كل قطعة معزولة كما في الموقع، والترتيب المرئي يطابق المرجع", async () => {
    await hooks().openFile("ا.م");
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
    await waitFor("عزل القطع", () => view().contentDOM.querySelectorAll(".cm-bidi-token").length >= 20, 5000);
    await sleep(300);
    const lines = [...view().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const notes: string[] = [];
    CASES.forEach(([text, expected], i) => {
      const shown = visualOrder(lines[i]);
      const site = reference(i + 1, true);
      const plain = reference(i + 1, false);
      const wanted = visualOrder(site);
      const without = visualOrder(plain);
      site.remove();
      plain.remove();
      check(lines[i].textContent === text, `نص السطر ${i + 1} تغيّر: ${lines[i].textContent}`);
      check(shown === wanted, `«${text}»: المحرر يرسم ${shown} والمرجع بقواعد الموقع ${wanted}`);
      if (expected) check(shown === expected, `«${text}»: الترتيب المرئي ${shown} والمتوقع ${expected}`);
      notes.push(`${text} ⇒ ${shown}${without !== shown ? ` (بلا عزل: ${without})` : ""}`);
    });
    // «10-3» بلا عزل وبلا حرف عربي قبلها تُرسم عدداً لاتينياً واحداً من اليسار؛ بالعزل كما كُتبت من اليمين.
    // (بعد حرف عربي تصير الأرقام «أرقاماً عربية» عند الخوارزمية فتُرسم من اليمين حتى بلا عزل.)
    const plain = reference(9, false);
    check(visualOrder(plain) === "10-3", `المرجع بلا عزل: ${visualOrder(plain)}`);
    plain.remove();
    // النص العربي داخل الاقتباس: علامة الفتح يمين النص وعلامة الإغلاق يساره، والنص متصل بينهما
    const quoted = visualOrder(lines[3]);
    check(quoted.startsWith('"') && quoted.endsWith('"=ن') && quoted.includes("صن"), `سطر الاقتباس: ${quoted}`);
    // السالب مع عدده قطعة يسارية
    check(lines[4].querySelector(".cm-bidi-ltr")?.textContent === "-5", "السالب لم يُضم إلى عدده");
    await shot("d1-code-direction");
    await sleep(2500);        // اللقطة تؤخذ من خارج التطبيق عبر الخادم الافتراضي: مهلة قبل تغيير النص
    // المؤشر يطابق الرسم: موضع كل حرف عند CodeMirror هو موضعه في الصفحة (العزل معلَن له)
    const first = view().state.doc.line(1);
    const boxes: DOMRect[] = [];
    const walker = document.createTreeWalker(lines[0], NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.textContent!.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        boxes.push(range.getBoundingClientRect());
      }
    }
    for (let offset = 4; offset < 8; offset++) {
      const pos = first.from + offset;
      const box = boxes[offset];
      const edges = [view().coordsAtPos(pos, 1)!.left, view().coordsAtPos(pos + 1, -1)!.left].sort((x, y) => x - y);
      check(Math.abs(edges[0] - box.left) < 1.5 && Math.abs(edges[1] - box.right) < 1.5,
        `موضع المؤشر حول «${first.text[offset]}»: ${edges[0]}–${edges[1]} مقابل ${box.left}–${box.right}`);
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
