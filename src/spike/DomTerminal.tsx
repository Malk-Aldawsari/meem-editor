// تجربة الطرفية: العرض بعناصر نص عادية. كل سطر div، وكل مقطع بالسمات نفسها span؛ فالمتصفح هو من يصل
// الحروف العربية ويرتّب الاتجاه (BiDi). لا canvas. حالة الشاشة تأتي جاهزة من الخلفية (vt100).
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { keyToBytes } from "./keys";

export interface Run { c: number; w: number; t: string; o?: number[]; fg?: string; bg?: string; a?: string }
export interface Line { y: number; runs: Run[]; wrapped: boolean }
export interface Snapshot {
  id: number; rows: number; cols: number; cursor: [number, number]; hide_cursor: boolean; alternate: boolean;
  application_cursor: boolean; bracketed_paste: boolean; scrollback: number;
  /** الأسطر التي تغيّرت في هذه اللقطة. */
  lines: Line[];
  /** الشاشة كاملة بعد تطبيق اللقطة (تملؤها الواجهة). */
  all?: (Line | undefined)[];
}

const BASE16 = [
  "#1e1e1e", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
  "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#ffffff",
];
const FG = "#d4d4d4";
const BG = "#101010";

function cssColor(c: string | undefined, fallback: string): string {
  if (c === undefined) return fallback;
  if (c.startsWith("#")) return c;
  const n = Number(c);
  if (n < 16) return BASE16[n];
  if (n < 232) {
    const v = n - 16;
    const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
    return `rgb(${level(Math.floor(v / 36))},${level(Math.floor(v / 6) % 6)},${level(v % 6)})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const RLM = "‏";

function runStyle(run: Run, cw: number, extraCells = 0): React.CSSProperties {
  const a = run.a ?? "";
  let fg = cssColor(run.fg, FG);
  let bg = run.bg === undefined ? undefined : cssColor(run.bg, BG);
  if (a.includes("v")) [fg, bg] = [bg ?? BG, fg];
  return {
    width: (run.w + extraCells) * cw,
    color: fg,
    backgroundColor: bg,
    fontWeight: a.includes("b") ? 700 : undefined,
    fontStyle: a.includes("i") ? "italic" : undefined,
    textDecoration: a.includes("u") ? "underline" : undefined,
    opacity: a.includes("d") ? 0.6 : undefined,
  };
}

/** إزاحة الخلية cell داخل نص المقطع (بوحدات UTF-16)، ونهايتها. */
function cellRange(run: Run, cell: number): [number, number] {
  if (!run.o) return [cell, cell + 1];
  // الخلايا العريضة تشغل عمودين: نجد الخلية التي يقع فيها العمود
  let col = 0;
  for (let i = 0; i < run.o.length; i++) {
    const end = i + 1 < run.o.length ? run.o[i + 1] : run.t.length;
    const wide = run.o.length < run.w && /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|[\uD83C-\uD83E][\uDC00-\uDFFF]/.test(run.t.slice(run.o[i], end));
    const width = wide ? 2 : 1;
    if (cell < col + width) return [run.o[i], end];
    col += width;
  }
  return [run.t.length, run.t.length];
}

interface RowProps {
  line: Line | undefined; cursor: number | null; cw: number; height: number;
  /** الشاشة البديلة (vim, htop): الاتجاه الأساسي يسار-يمين دائماً، كي لا ينقلب تخطيط برنامج يرسم الشاشة كلها. */
  grid: boolean;
}

/**
 * سطر واحد. كل مقطع صندوق inline-block بعرض خلاياه (فتبقى الأعمدة بعده في مواضعها)، واتجاه نصه
 * dir="auto": المتصفح يرتّب ما بداخله. المؤشر span حول حرف خليته، فيظهر حيث يضع المتصفح ذلك الحرف.
 */
const Row = memo(({ line, cursor, cw, height, grid }: RowProps) => {
  const runs = line?.runs ?? [];
  const end = runs.length ? runs[runs.length - 1].c + runs[runs.length - 1].w : 0;
  const last = runs[runs.length - 1];
  // المؤشر بعد آخر النص مباشرة وقبله حرف عربي: يُلحق بالمقطع نفسه بعد علامة RLM، فيرسمه المتصفح حيث
  // سيظهر الحرف العربي التالي (يسار الكلمة) لا في الخلية الفارغة يمينها.
  // وكذلك حين المقطع الأخير كله يمين-يسار (أول حرف قوي فيه عربي) والمؤشر بعده بفراغات: سطر مثل «ما اسمك؟ »
  // ينتظر إدخالاً، وما سيُكتب يظهر يسار النص لا يمينه.
  const gap = cursor !== null ? cursor - end : 0;
  const rtlRun = last !== undefined && RTL.test((/[A-Za-z\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.exec(last.t) ?? [""])[0]);
  const attach = cursor !== null && last !== undefined && !grid &&
    ((gap === 0 && RTL.test(last.t.slice(-1))) || (gap >= 0 && gap <= 2 && rtlRun));
  return (
    <div className="trow" style={{ height, lineHeight: `${height}px` }} data-y={line?.y}>
      {runs.map((run, i) => {
        const inside = cursor !== null && cursor >= run.c && cursor < run.c + run.w;
        const tail = attach && i === runs.length - 1;
        let content: React.ReactNode = run.t;
        if (inside) {
          const [from, to] = cellRange(run, cursor - run.c);
          content = <>{run.t.slice(0, from)}<span className="tcur">{run.t.slice(from, to) || " "}</span>{run.t.slice(to)}</>;
        } else if (tail) {
          content = <>{run.t}{" ".repeat(gap)}{RLM}<span className="tcur">{" "}</span>{RLM}</>;
        }
        return <span key={i} className="trun" dir={grid ? "ltr" : "auto"} style={runStyle(run, cw, tail ? gap + 1 : 0)}>{content}</span>;
      })}
      {cursor !== null && cursor >= end && !attach && (
        <>
          {cursor > end && <span className="trun" style={{ width: (cursor - end) * cw }}>{" ".repeat(cursor - end)}</span>}
          <span className="trun" style={{ width: cw }}><span className="tcur">{" "}</span></span>
        </>
      )}
    </div>
  );
});

export interface DomTerminalProps {
  id: number | null;
  snapshot: Snapshot | null;
  onSize: (cols: number, rows: number) => void;
  /** يُستدعى مع كل لقطة رُسمت (للقياس). */
  fontSize?: number;
}

export function DomTerminal({ id, snapshot, onSize, fontSize = 15 }: DomTerminalProps) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const [cell, setCell] = useState({ cw: 9, lh: 19 });
  const modes = useRef({ applicationCursor: false, bracketedPaste: false });

  const lines = snapshot?.all ?? [];
  if (snapshot) modes.current = { applicationCursor: snapshot.application_cursor, bracketedPaste: snapshot.bracketed_paste };

  // قياس الخلية من الخط نفسه، ثم عدد الأعمدة والأسطر من حجم الصندوق
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current;
      const p = probe.current;
      if (!el || !p) return;
      const cw = p.getBoundingClientRect().width / 20;
      const lh = Math.ceil(fontSize * 1.3);
      setCell({ cw, lh });
      onSize(Math.max(2, Math.floor((el.clientWidth - 8) / cw)), Math.max(2, Math.floor((el.clientHeight - 4) / lh)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize]);

  const send = useCallback((data: string) => {
    if (id !== null && data) void invoke("term_write", { id, data });
  }, [id]);

  const paste = useCallback((text: string) => {
    const clean = text.replace(/\r?\n/g, "\r");
    send(modes.current.bracketedPaste ? `\x1b[200~${clean}\x1b[201~` : clean);
  }, [send]);

  /** نص التحديد كما في الـ DOM (ترتيبه منطقي)، بلا علامة الاتجاه والفراغ اللذين يضيفهما رسم المؤشر. */
  const selectedText = () => (window.getSelection()?.toString() ?? "").replace(/\u200F/g, "").replace(/\u00A0/g, " ");

  // النسخ: حدث copy متزامن داخل ضغطة المفتاح نفسها (واجهة navigator.clipboard مرفوضة في WebKitGTK بلا إذن)
  const copy = useCallback(() => {
    const text = selectedText();
    if (!text) return;
    const onCopy = (e: ClipboardEvent) => {
      e.clipboardData?.setData("text/plain", text);
      e.preventDefault();
    };
    let fired = false;
    const listener = (e: ClipboardEvent) => { fired = true; onCopy(e); };
    document.addEventListener("copy", listener, { once: true });
    const ok = document.execCommand("copy");
    document.removeEventListener("copy", listener);
    (window as unknown as Record<string, unknown>).__copyResult = { ok, fired, length: text.length };     // للتقرير
  }, []);

  // اللصق بـ Ctrl+Shift+V: قراءة الحافظة من الصفحة مرفوضة في WebKitGTK، فتُقرأ من الخلفية (حل مؤقت للتجربة)
  const pasteFromClipboard = useCallback(() => {
    void navigator.clipboard.readText()
      .catch(() => invoke<string>("term_clipboard"))
      .then(paste)
      .catch(() => { (window as unknown as Record<string, unknown>).__pasteDenied = true; });
  }, [paste]);

  // لوحة المفاتيح على مستوى النافذة: بعد تحديد بالفأرة يخرج التركيز من حقل الإدخال، والمفاتيح يجب أن تبقى تعمل
  const handlers = useRef({ copy, pasteFromClipboard, send });
  handlers.current = { copy, pasteFromClipboard, send };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const h = handlers.current;
      // Ctrl+Shift+C، أو Ctrl+Insert (في بناء التطوير يلتقط فاحص WebKit الاختصار Ctrl+Shift+C قبل الصفحة)
      if ((e.ctrlKey && e.shiftKey && e.code === "KeyC") || (e.ctrlKey && !e.shiftKey && e.key === "Insert")) {
        e.preventDefault();
        h.copy();
        return;
      }
      if (e.ctrlKey && e.shiftKey && e.code === "KeyV") {
        e.preventDefault();
        h.pasteFromClipboard();
        return;
      }
      // الكتابة تعود إلى الطرفية — لا عند مفاتيح التعديل وحدها: التركيز يُسقط التحديد قبل أن يكتمل اختصار النسخ
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      if (e.target !== input.current) input.current?.focus();
      if (e.shiftKey && e.key === "Insert") return;                 // لصق النظام: يصل كحدث paste على حقل الإدخال
      if (e.isComposing) return;
      const bytes = keyToBytes(e, modes.current.applicationCursor);
      if (bytes !== null) {
        e.preventDefault();
        h.send(bytes);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const cursorRow = snapshot && !snapshot.hide_cursor && snapshot.scrollback === 0 ? snapshot.cursor[0] : -1;
  const cursorCol = snapshot ? snapshot.cursor[1] : 0;

  return (
    <div
      ref={box}
      className="tbox"
      style={{ fontSize }}
      data-testid="dom-terminal"
      onMouseUp={() => { if (!window.getSelection()?.toString()) input.current?.focus(); }}
      onWheel={(e) => { if (id !== null) void invoke("term_scroll", { id, delta: e.deltaY < 0 ? 3 : -3, redraw: false }); }}
    >
      <span ref={probe} className="tprobe">MMMMMMMMMMMMMMMMMMMM</span>
      <textarea
        ref={input}
        className="tinput"
        autoFocus
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-testid="dom-terminal-input"
        onInput={(e) => {
          const el = e.currentTarget;
          if ((e.nativeEvent as InputEvent).isComposing) return;
          send(el.value);
          el.value = "";
        }}
        onCompositionEnd={(e) => { send(e.currentTarget.value); e.currentTarget.value = ""; }}
        onPaste={(e) => { e.preventDefault(); paste(e.clipboardData.getData("text")); }}
      />
      <div className="tscreen" dir="ltr">
        {lines.map((line, y) => (
          <Row key={y} line={line} cursor={y === cursorRow ? cursorCol : null} cw={cell.cw} height={cell.lh} grid={snapshot?.alternate ?? false} />
        ))}
      </div>
    </div>
  );
}
