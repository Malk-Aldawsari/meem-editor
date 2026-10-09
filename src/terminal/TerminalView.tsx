// عرض طرفية واحدة بعناصر نص عادية: كل سطر div، وكل مقطع بالسمات نفسها span بعرض خلاياه؛ فالمتصفح هو من
// يصل الحروف العربية ويرتّب الاتجاه (BiDi). لا canvas. حالة الشاشة تأتي جاهزة من الخلفية (alacritty_terminal).
import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { findLocations } from "../language/diagnostics";
import { encodeMouse, keyToBytes } from "./keys";

export interface Run { c: number; w: number; t: string; o?: number[]; fg?: string; bg?: string; a?: string }
export interface Line { y: number; runs: Run[]; wrapped: boolean }
export interface Snapshot {
  id: number; rows: number; cols: number; cursor: [number, number]; hide_cursor: boolean; alternate: boolean;
  application_cursor: boolean; bracketed_paste: boolean; mouse: string; scrollback: number; history: number;
  title: string | null;
  /** الأسطر التي تغيّرت في هذه اللقطة. */
  lines: Line[];
}
/** الشاشة كاملة بعد تطبيق اللقطات (الأسطر التي لم تتغير تحتفظ بهويتها فلا يُعاد رسمها). */
export interface ScreenModel extends Snapshot { all: (Line | undefined)[] }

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
const STRONG = /[A-Za-z֐-ࣿיִ-﷿ﹰ-﻿]/;
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|[\uD83C-\uD83E][\uDC00-\uDFFF]/;
const RLM = "‏";
const NBSP = " ";

function runStyle(run: Run, cw: number, extraCells = 0): React.CSSProperties {
  const a = run.a ?? "";
  let fg = cssColor(run.fg, FG);
  let bg = run.bg === undefined ? undefined : cssColor(run.bg, BG);
  if (a.includes("v")) [fg, bg] = [bg ?? BG, fg];
  const decoration = [a.includes("u") ? "underline" : "", a.includes("s") ? "line-through" : ""].join(" ").trim();
  return {
    width: (run.w + extraCells) * cw,
    color: fg,
    backgroundColor: bg,
    fontWeight: a.includes("b") ? 700 : undefined,
    fontStyle: a.includes("i") ? "italic" : undefined,
    textDecoration: decoration || undefined,
    opacity: a.includes("d") ? 0.6 : undefined,
  };
}

/** إزاحة الخلية cell داخل نص المقطع (بوحدات UTF-16)، ونهايتها. */
function cellRange(run: Run, cell: number): [number, number] {
  if (!run.o) return [cell, cell + 1];
  let col = 0;
  for (let i = 0; i < run.o.length; i++) {
    const end = i + 1 < run.o.length ? run.o[i + 1] : run.t.length;
    const width = run.o.length < run.w && WIDE.test(run.t.slice(run.o[i], end)) ? 2 : 1;
    if (cell < col + width) return [run.o[i], end];
    col += width;
  }
  return [run.t.length, run.t.length];
}

/**
 * تجربة: اتجاه عرض أسطر الصدفة (الشاشة العادية). الشاشة البديلة (vim, htop) تبقى يسارية دائماً.
 *   ltr         كما هو: الأسطر من اليسار.
 *   rtl-align   (أ) الصف كما هو لكن مرصوص إلى الحافة اليمنى.
 *   rtl-flow    (ب) الصف يمين-يسار: المقاطع تتتابع من اليمين وكل مقطع فقرة يمين-يسار، ورموز الصناديق تُقلب.
 *   rtl-anchor  (ب٢) المقاطع من اليمين، لكن النص اللاتيني يبقى فقرة يسار-يمين؛ وسطر الإدخال يأخذ ما بقي من العرض.
 */
export type ShellMode = "ltr" | "rtl-align" | "rtl-flow" | "rtl-anchor";

const MIRROR: Record<string, string> = {
  "┌": "┐", "┐": "┌", "└": "┘", "┘": "└", "├": "┤", "┤": "├", "╭": "╮", "╮": "╭", "╰": "╯", "╯": "╰",
  "╼": "╾", "╾": "╼", "╔": "╗", "╗": "╔", "╚": "╝", "╝": "╚", "╠": "╣", "╣": "╠", "▶": "◀", "◀": "▶", "→": "←", "←": "→",
};
/** رموز الصناديق لا يقلبها المتصفح (الأقواس يقلبها): تُبدَّل هنا للعرض فقط. */
const mirrorBoxes = (text: string) => text.replace(/[┌┐└┘├┤╭╮╰╯╼╾╔╗╚╝╠╣▶◀→←]/g, (c) => MIRROR[c]);

export type LinkHandler = (file: string | null, line: number, column: number) => void;

interface Decor { extension: string; onLink?: LinkHandler; search: string }

/** نص مقطع مع روابط مواضع الكود («ملف.م:4:6»، «ملف.م، سطر 3»، «سطر 4:6») وتمييز نص البحث. */
function decorate(text: string, decor: Decor, keyBase: string): React.ReactNode {
  type Mark = { from: number; to: number; node: (s: string, k: string) => React.ReactNode };
  const marks: Mark[] = [];
  if (decor.onLink) {
    // «سطر N» بلا عمود يُقبل فقط في أسطر تقرير الذاكرة (مسافة بادئة ثم «سطر N:» أو «ملف.م، سطر N:»):
    // الطرفية لا تفرّق مخرجات البرنامج عن رسائل المجمّع، وبرنامج المستخدم قد يطبع «سطر 1»
    const loose = /^\s+(?:\S+[،,] )?سطر \d+: /.test(text);
    for (const loc of findLocations(text, decor.extension, loose)) {
      marks.push({
        from: loc.index, to: loc.index + loc.length,
        node: (s, k) => (
          <span
            key={k} className="tlink" role="link" title="انتقل إلى هذا الموضع في المحرر (Ctrl+نقرة)"
            data-file={loc.file ?? ""} data-line={loc.line} data-column={loc.column}
            onClick={(e) => { if (e.ctrlKey || e.metaKey) decor.onLink!(loc.file, loc.line, loc.column); }}
          >{s}</span>
        ),
      });
    }
  }
  if (decor.search) {
    const hay = text.toLowerCase();
    const needle = decor.search.toLowerCase();
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) {
      if (!marks.some((m) => i < m.to && i + needle.length > m.from)) {
        marks.push({ from: i, to: i + needle.length, node: (s, k) => <mark key={k} className="tfound">{s}</mark> });
      }
    }
  }
  if (marks.length === 0) return text;
  marks.sort((a, b) => a.from - b.from);
  const out: React.ReactNode[] = [];
  let last = 0;
  marks.forEach((m, i) => {
    if (m.from < last) return;
    if (m.from > last) out.push(text.slice(last, m.from));
    out.push(m.node(text.slice(m.from, m.to), `${keyBase}-${i}`));
    last = m.to;
  });
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface RowProps {
  line: Line | undefined; cursor: number | null; cw: number; height: number;
  /** الشاشة البديلة (vim, htop): الاتجاه الأساسي يسار-يمين دائماً، كي لا ينقلب تخطيط برنامج يرسم الشاشة كلها. */
  grid: boolean;
  decor: Decor;
  mode: ShellMode;
  /** عدد أعمدة الطرفية (ليأخذ سطر الإدخال ما بقي من العرض في rtl-anchor). */
  cols: number;
}

/**
 * سطر واحد. كل مقطع صندوق inline-block بعرض خلاياه (فتبقى الأعمدة بعده في مواضعها)، واتجاه نصه
 * dir="auto": المتصفح يرتّب ما بداخله. المؤشر span حول حرف خليته، فيظهر حيث يضع المتصفح ذلك الحرف.
 */
const Row = memo(({ line, cursor, cw, height, grid, decor, mode, cols }: RowProps) => {
  const runs = line?.runs ?? [];
  const end = runs.length ? runs[runs.length - 1].c + runs[runs.length - 1].w : 0;
  const last = runs[runs.length - 1];
  const flow = !grid && (mode === "rtl-flow" || mode === "rtl-anchor");        // المقاطع تتتابع من اليمين
  const show = (text: string) => (flow ? mirrorBoxes(text) : text);
  const runDir = (run: Run) =>
    grid ? "ltr" : mode === "rtl-flow" ? "rtl" : mode === "rtl-anchor" ? (STRONG.test(run.t) ? "auto" : "rtl") : "auto";
  // المؤشر بعد آخر النص وقبله حرف عربي، أو المقطع الأخير كله يمين-يسار (سطر ينتظر إدخالاً مثل «ما اسمك؟ »):
  // يُلحق بالمقطع بين علامتي RLM، فيرسمه المتصفح حيث سيظهر الحرف العربي التالي (يسار النص) لا في الخلية الفارغة يمينه.
  const gap = cursor !== null ? cursor - end : 0;
  const rtlRun = last !== undefined && RTL.test((STRONG.exec(last.t) ?? [""])[0]);
  // rtl-anchor: سطر الإدخال يأخذ مقطعه الأخير ما بقي من العرض، والمؤشر داخله عند آخر النص المنطقي
  const fill = mode === "rtl-anchor" && !grid && cursor !== null && last !== undefined && gap >= 0;
  const attach = cursor !== null && last !== undefined && !grid &&
    (fill || (mode === "rtl-flow" && gap >= 0) || (gap === 0 && RTL.test(last.t.slice(-1))) || (gap >= 0 && gap <= 2 && rtlRun));
  const wrapRtl = mode !== "rtl-flow" && (!fill || RTL.test(last?.t.slice(-1) ?? "") || (rtlRun && gap <= 2));
  return (
    <div
      className="trow" dir={flow ? "rtl" : "ltr"}
      style={{ height, lineHeight: `${height}px`, textAlign: !grid && mode !== "ltr" ? "right" : undefined }}
    >
      {runs.map((run, i) => {
        const inside = cursor !== null && cursor >= run.c && cursor < run.c + run.w;
        const tail = attach && i === runs.length - 1;
        let content: React.ReactNode;
        if (inside) {
          const [from, to] = cellRange(run, cursor - run.c);
          content = <>{decorate(show(run.t.slice(0, from)), decor, "a")}<span className="tcur">{show(run.t.slice(from, to)) || NBSP}</span>{decorate(show(run.t.slice(to)), decor, "b")}</>;
        } else if (tail) {
          content = <>{decorate(show(run.t), decor, "a")}{" ".repeat(gap)}{wrapRtl ? RLM : ""}<span className="tcur">{NBSP}</span>{wrapRtl ? RLM : ""}</>;
        } else {
          content = decorate(show(run.t), decor, "a");
        }
        const extra = tail ? (fill ? Math.max(gap + 1, cols - end) : gap + 1) : 0;
        // في الوضعين اليمينيين المقاطع نص متصل في فقرة واحدة يمين-يسار (لا صناديق): المتصفح يرتّب السطر كله،
        // فيبقى «geef@parrot» بترتيبه ولو تلوّنت أجزاؤه. الاستثناء: مقطع الإدخال الممتد في rtl-anchor.
        if (flow && !(tail && fill)) {
          const { width: _width, ...style } = runStyle(run, cw, 0);
          void _width;
          return <span key={i} className="trun-inline" style={style}>{content}</span>;
        }
        return <span key={i} className="trun" dir={runDir(run)} style={runStyle(run, cw, extra)}>{content}</span>;
      })}
      {cursor !== null && cursor >= end && !attach && (
        <>
          {cursor > end && <span className="trun" style={{ width: (cursor - end) * cw }}>{" ".repeat(cursor - end)}</span>}
          <span className="trun" style={{ width: cw }}><span className="tcur">{NBSP}</span></span>
        </>
      )}
    </div>
  );
});

export interface TerminalViewProps {
  id: number | null;
  screen: ScreenModel | null;
  fontFamily: string;
  fontSize: number;
  /** امتداد الملفات المصدرية (لروابط المواضع)، ومعالج النقر عليها. */
  extension: string;
  onLink?: LinkHandler;
  /** نص البحث الجاري (يُميَّز في الأسطر المعروضة). */
  search: string;
  /** اتجاه عرض أسطر الصدفة (تجربة). */
  shellMode?: ShellMode;
  onSize: (cols: number, rows: number) => void;
  /** اختصارات تخص اللوحة لا الطرفية: يرجع true إن عالج المفتاح. */
  onShortcut?: (e: React.KeyboardEvent) => boolean;
  /** يُبلَّغ إن كان الخط المختار لا يعرض الحروف العربية بعرض الخلية (فتختل الأعمدة). */
  onFontCheck?: (arabicFits: boolean) => void;
}

/** سجل ما وصل حقل الإدخال من نص (لتشخيص أي إدخال لم يرسله أحد): آخر 200 حدث. */
export const inputLog: { data: string; trusted: boolean; at: number }[] = [];

export function TerminalView({ id, screen, fontFamily, fontSize, extension, onLink, search, shellMode = "ltr", onSize, onShortcut, onFontCheck }: TerminalViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const arabicProbe = useRef<HTMLSpanElement>(null);
  const [cell, setCell] = useState({ cw: 9, lh: 19 });
  const modes = useRef({ applicationCursor: false, bracketedPaste: false, mouse: "", alternate: false });
  const pressed = useRef(-1);

  const lines = screen?.all ?? [];
  if (screen) {
    modes.current = {
      applicationCursor: screen.application_cursor, bracketedPaste: screen.bracketed_paste,
      mouse: screen.mouse, alternate: screen.alternate,
    };
  }

  // قياس الخلية من الخط نفسه، ثم عدد الأعمدة والأسطر من حجم الصندوق
  useLayoutEffect(() => {
    const measure = () => {
      const el = box.current;
      const p = probe.current;
      if (!el || !p || el.clientWidth === 0) return;
      const cw = p.getBoundingClientRect().width / 20;
      const lh = Math.ceil(fontSize * 1.3);
      if (cw <= 0) return;
      setCell({ cw, lh });
      onSize(Math.max(2, Math.floor((el.clientWidth - 8) / cw)), Math.max(2, Math.floor((el.clientHeight - 4) / lh)));
      if (arabicProbe.current) {
        const arabic = arabicProbe.current.getBoundingClientRect().width / 20;
        onFontCheck?.(Math.abs(arabic - cw) < 0.6);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    void document.fonts?.ready.then(measure);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fontSize, fontFamily]);

  const send = useCallback((data: string) => {
    if (id !== null && data) void invoke("term_write", { id, data }).catch(() => undefined);
  }, [id]);

  const paste = useCallback((text: string) => {
    const clean = text.replace(/\r?\n/g, "\r");
    send(modes.current.bracketedPaste ? `\x1b[200~${clean}\x1b[201~` : clean);
  }, [send]);

  /** نص التحديد كما في الـ DOM (ترتيبه منطقي)، بلا علامة الاتجاه والفراغ اللذين يضيفهما رسم المؤشر. */
  const selectedText = () => (window.getSelection()?.toString() ?? "").replace(/‏/g, "").replace(/ /g, " ");

  const copy = useCallback(() => {
    const text = selectedText();
    if (text) void writeText(text).catch(() => undefined);
    return text;
  }, []);

  const pasteFromClipboard = useCallback(() => {
    void readText().then((text) => { if (text) paste(text); }).catch(() => undefined);
  }, [paste]);

  // الأحداث تصعد إلى الصندوق من حقل الإدخال ومن الصندوق نفسه (بعد تحديد بالفأرة يكون التركيز عليه)
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (onShortcut?.(e)) return;
    if ((e.ctrlKey && e.shiftKey && e.code === "KeyC") || (e.ctrlKey && !e.shiftKey && e.key === "Insert")) {
      e.preventDefault();
      copy();
      return;
    }
    if ((e.ctrlKey && e.shiftKey && e.code === "KeyV") || (e.shiftKey && !e.ctrlKey && e.key === "Insert")) {
      e.preventDefault();
      pasteFromClipboard();
      return;
    }
    // لا تركيز عند مفاتيح التعديل وحدها: التركيز يُسقط التحديد قبل أن يكتمل اختصار النسخ
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
    if (e.shiftKey && (e.key === "PageUp" || e.key === "PageDown") && id !== null) {
      e.preventDefault();
      void invoke("term_scroll", { id, delta: e.key === "PageUp" ? 10 : -10, bottom: false });
      return;
    }
    if (e.target !== input.current) input.current?.focus();
    if (e.nativeEvent.isComposing) return;
    const bytes = keyToBytes(e, modes.current.applicationCursor);
    if (bytes !== null) {
      e.preventDefault();
      send(bytes);
    }
  };

  /** خلية الشبكة تحت مؤشر الفأرة (العمود المرئي = عمود الشبكة في البرامج التي تطلب الفأرة: الشاشة البديلة يسار-يمين). */
  const cellAt = (e: React.MouseEvent) => {
    const rect = box.current!.querySelector(".tscreen")!.getBoundingClientRect();
    return {
      col: Math.max(0, Math.floor((e.clientX - rect.left) / cell.cw)),
      row: Math.max(0, Math.floor((e.clientY - rect.top) / cell.lh)),
    };
  };
  /** البرنامج طلب الفأرة و Shift غير مضغوط: الحدث له لا للتحديد. */
  const report = (e: React.MouseEvent, kind: "press" | "release" | "move" | "wheel", button: number): boolean => {
    if (!modes.current.mouse || e.shiftKey) return false;
    const bytes = encodeMouse({ kind, button, ...cellAt(e), alt: e.altKey, ctrl: e.ctrlKey }, modes.current.mouse);
    if (bytes) send(bytes);
    e.preventDefault();
    return true;
  };

  const cursorRow = screen && !screen.hide_cursor ? screen.cursor[0] : -1;
  const cursorCol = screen ? screen.cursor[1] : 0;
  const decor: Decor = { extension, onLink, search };
  const decorKey = `${extension}\u0000${search}\u0000${onLink ? 1 : 0}`;
  const stableDecor = useRef({ key: "", value: decor });
  if (stableDecor.current.key !== decorKey) stableDecor.current = { key: decorKey, value: decor };
  else stableDecor.current.value.onLink = onLink;

  return (
    <div
      ref={box}
      className="tbox"
      tabIndex={-1}
      style={{ fontSize, fontFamily }}
      data-testid="terminal-view"
      onKeyDown={onKeyDown}
      onMouseDown={(e) => { pressed.current = e.button; if (report(e, "press", e.button)) return; }}
      onMouseUp={(e) => {
        pressed.current = -1;
        if (report(e, "release", e.button)) return;
        if (!window.getSelection()?.toString()) input.current?.focus();
      }}
      onMouseMove={(e) => { if (modes.current.mouse && (pressed.current >= 0 || modes.current.mouse.includes("m"))) report(e, "move", pressed.current); }}
      onContextMenu={(e) => { if (modes.current.mouse && !e.shiftKey) e.preventDefault(); }}
      onWheel={(e) => {
        if (id === null) return;
        const up = e.deltaY < 0;
        if (modes.current.mouse && !e.shiftKey) {
          const bytes = encodeMouse({ kind: "wheel", button: up ? 0 : 1, ...cellAt(e) }, modes.current.mouse);
          if (bytes) send(bytes);
        } else if (modes.current.alternate) {
          send(keyToBytes({ key: up ? "ArrowUp" : "ArrowDown", ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, modes.current.applicationCursor)!.repeat(3));
        } else {
          void invoke("term_scroll", { id, delta: up ? 3 : -3, bottom: false });
        }
      }}
    >
      <span ref={probe} className="tprobe">MMMMMMMMMMMMMMMMMMMM</span>
      <span ref={arabicProbe} className="tprobe" dir="rtl">ب ب ب ب ب ب ب ب ب ب </span>
      <textarea
        ref={input}
        className="tinput"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-testid="terminal-input"
        onInput={(e) => {
          const el = e.currentTarget;
          if ((e.nativeEvent as InputEvent).isComposing) return;
          inputLog.push({ data: el.value, trusted: e.nativeEvent.isTrusted, at: Date.now() });
          if (inputLog.length > 200) inputLog.shift();
          send(el.value);
          el.value = "";
        }}
        onCompositionEnd={(e) => { send(e.currentTarget.value); e.currentTarget.value = ""; }}
        onPaste={(e) => { e.preventDefault(); paste(e.clipboardData.getData("text")); }}
      />
      <div className="tscreen" dir="ltr">
        {lines.map((line, y) => (
          <Row
            key={y} line={line} cursor={y === cursorRow ? cursorCol : null} cw={cell.cw} height={cell.lh}
            grid={screen?.alternate ?? false} decor={stableDecor.current.value} mode={shellMode} cols={screen?.cols ?? 0}
          />
        ))}
      </div>
    </div>
  );
}

/** يركّز حقل إدخال الطرفية المعروضة (بعد فتح تبويب أو الضغط على زر). */
export function focusTerminal() {
  document.querySelector<HTMLTextAreaElement>('[data-testid="terminal-input"]')?.focus();
}
