// عرض طرفية واحدة بعناصر نص عادية: كل سطر div ومقاطعه span؛ فالمتصفح هو من يصل الحروف العربية ويرتّب
// الاتجاه (BiDi). لا canvas. حالة الشاشة تأتي جاهزة من الخلفية (alacritty_terminal).
// للشاشة العادية وضع واحد «يميني»: كل سطر فقرة يمين-يسار (FlowRow). الشاشة البديلة (vim, htop) شبكة يسارية (GridRow).
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { findLocations } from "../language/diagnostics";
import { Piece, RightPrompt, isPlainLtr, layoutPart, layoutRow, rightPrompt } from "./bidi";
import { DEBUG_EVENTS, debugInput, describeEvent, inputDebugFile } from "./inputDebug";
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

export type LinkHandler = (file: string | null, line: number, column: number) => void;

interface Decor { extension: string; onLink?: LinkHandler; search: string }
interface Mark { from: number; to: number; node: (s: string, k: string) => React.ReactNode }

/** علامات سطر كامل: روابط مواضع الكود («ملف.م:4:6»، «ملف.م، سطر 3»، «سطر 4:6») ونتائج البحث، بمواضعها في نص السطر. */
function findMarks(text: string, decor: Decor): Mark[] {
  const marks: Mark[] = [];
  if (decor.onLink) {
    // «سطر N» بلا عمود يُقبل فقط في أسطر تقرير الذاكرة (مسافة بادئة ثم «سطر N:» أو «ملف.م، سطر N:»):
    // الطرفية لا تفرّق مخرجات البرنامج عن رسائل المجمّع، وبرنامج المستخدم قد يطبع «سطر 1»
    const loose = /^\s+(?:\S+, )?line \d+: /.test(text);
    for (const loc of findLocations(text, decor.extension, loose)) {
      marks.push({
        from: loc.index, to: loc.index + loc.length,
        node: (s, k) => (
          <span
            key={k} className="tlink" role="link" title="Go to this location in the editor (Ctrl+click)"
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
  return marks.sort((a, b) => a.from - b.from);
}

/** الجزء [from, to) من نص السطر بعلاماته (العلامة التي تقطعها حدود القطع تُرسم أجزاءً بالسلوك نفسه). */
function slice(row: string, from: number, to: number, marks: Mark[], keyBase: string): React.ReactNode {
  if (to <= from) return null;
  const hit = marks.filter((m) => m.from < to && m.to > from);
  if (hit.length === 0) return row.slice(from, to);
  const out: React.ReactNode[] = [];
  let last = from;
  hit.forEach((m, i) => {
    const a = Math.max(m.from, last);
    const b = Math.min(m.to, to);
    if (b <= a) return;
    if (a > last) out.push(row.slice(last, a));
    out.push(m.node(row.slice(a, b), `${keyBase}-${i}`));
    last = b;
  });
  if (last < to) out.push(row.slice(last, to));
  return out;
}

/** تخطيط السطر (نصه، بدايات مقاطعه، قطعه) محسوباً مرة لكل سطر: السطر الذي لم يتغير يحتفظ بهويته. */
interface RowLayout { text: string; starts: number[]; end: number; pieces: Piece[]; plain: boolean; blank: boolean }
const EMPTY_LAYOUT: RowLayout = { text: "", starts: [], end: 0, pieces: [], plain: false, blank: true };
const layouts = new WeakMap<Line, RowLayout>();
function rowLayout(line: Line | undefined): RowLayout {
  if (!line || line.runs.length === 0) return EMPTY_LAYOUT;
  let layout = layouts.get(line);
  if (!layout) {
    const texts = line.runs.map((r) => r.t);
    const starts: number[] = [];
    let at = 0;
    for (const t of texts) { starts.push(at); at += t.length; }
    const lastRun = line.runs[line.runs.length - 1];
    const pieces = layoutRow(texts);
    const text = texts.join("");
    layout = { text, starts, end: lastRun.c + lastRun.w, pieces, plain: isPlainLtr(pieces), blank: text.trim() === "" };
    layouts.set(line, layout);
  }
  return layout;
}

/**
 * عرض كتلة كل سطر يساري خالص (بالخلايا): الأسطر اليسارية المتتالية (ناتج ls -l، جدول، شيفرة) تُرصّ كتلة واحدة
 * بعرض أطولها ثم تُحاذى الكتلة إلى اليمين، فتبقى أعمدتها متحاذية. الأسطر الفارغة لا تقطع الكتلة. 0 = ليس يسارياً خالصاً.
 */
export function blockWidths(lines: (Line | undefined)[], cursorRow: number, cursorCol: number, cols: number): number[] {
  const out = new Array<number>(lines.length).fill(0);
  let members: number[] = [];
  let width = 0;
  const close = () => {
    for (const y of members) out[y] = width;
    members = [];
    width = 0;
  };
  lines.forEach((line, y) => {
    const layout = rowLayout(line);
    if (layout.blank) return;
    // سطر الإدخال الذي فيه محث أيمن يملأ العرض كله: ليس من كتلة جيرانه
    if (!layout.plain || (y === cursorRow && rightPromptOf(line, cursorCol, cols))) return close();
    members.push(y);
    width = Math.max(width, y === cursorRow ? Math.max(layout.end, cursorCol + 1) : layout.end);
  });
  close();
  return out;
}

interface RowProps {
  line: Line | undefined; cursor: number | null; cw: number; height: number;
  /** الشاشة البديلة (vim, htop): شبكة يسارية دائماً، كي لا ينقلب تخطيط برنامج يرسم الشاشة كلها. */
  grid: boolean;
  /** عرض كتلة السطر اليساري الخالص بالخلايا (0 لغيره)، وعدد أعمدة الطرفية. */
  block: number;
  cols: number;
  decor: Decor;
}

const CURSOR = <span className="tcur">{NBSP}</span>;

/** الخانة التي تحت المؤشر: مداها في نص السطر، أو null إن كان المؤشر بعد آخر النص. */
function cursorRange(runs: Run[], starts: number[], cursor: number | null): [number, number] | null {
  if (cursor === null) return null;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (cursor < run.c || cursor >= run.c + run.w) continue;
    const [from, to] = cellRange(run, cursor - run.c);
    return to > from ? [starts[i] + from, starts[i] + to] : null;
  }
  return null;
}

/** سطر من الشاشة البديلة: كل مقطع صندوق inline-block بعرض خلاياه، يساري الاتجاه، فتبقى الأعمدة في مواضعها. */
function GridRow({ line, cursor, cw, height, decor }: RowProps) {
  const runs = line?.runs ?? [];
  const { text, starts, end } = rowLayout(line);
  const marks = findMarks(text, decor);
  const at = cursorRange(runs, starts, cursor);
  return (
    <div className="trow" style={{ height, lineHeight: `${height}px` }}>
      {runs.map((run, i) => {
        const from = starts[i];
        const to = from + run.t.length;
        const inside = at !== null && at[0] >= from && at[0] < to;
        return (
          <span key={i} className="trun" dir="ltr" style={runStyle(run, cw)}>
            {inside
              ? <>{slice(text, from, at[0], marks, "a")}<span className="tcur">{text.slice(at[0], at[1])}</span>{slice(text, at[1], to, marks, "b")}</>
              : slice(text, from, to, marks, "a")}
          </span>
        );
      })}
      {cursor !== null && at === null && (
        <>
          {cursor > end && <span className="trun" style={{ width: (cursor - end) * cw }}>{" ".repeat(cursor - end)}</span>}
          <span className="trun" style={{ width: cw }}>{CURSOR}</span>
        </>
      )}
    </div>
  );
}

/** عمود الخانة التي فيها الحرف عند offset من نص السطر (عكس cellRange). بعد آخر النص: عمود نهاية السطر. */
export function cellOfOffset(runs: Run[], starts: number[], offset: number): number {
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const local = offset - starts[i];
    if (local < 0) return run.c;
    if (local >= run.t.length) continue;
    if (!run.o) return run.c + local;
    let col = 0;
    for (let k = 0; k < run.o.length; k++) {
      const next = k + 1 < run.o.length ? run.o[k + 1] : run.t.length;
      if (local < next) return run.c + col;
      col += run.o.length < run.w && WIDE.test(run.t.slice(run.o[k], next)) ? 2 : 1;
    }
    return run.c + run.w - 1;
  }
  const last = runs[runs.length - 1];
  return last ? last.c + last.w : 0;
}

/** المحث الأيمن في سطر المؤشر (إن وُجد). */
function rightPromptOf(line: Line | undefined, cursor: number | null, cols: number): RightPrompt | null {
  if (cursor === null || !line) return null;
  const { text, starts, end } = rowLayout(line);
  const at = cursorRange(line.runs, starts, cursor);
  return rightPrompt(text, at ? at[0] : text.length, end, cols);
}

/** علامة محث وحدها في آخر السطر («$» بلون مستقل وبلا فراغ بعدها): المؤشر بعدها يُفصل عنها بفراغ مرئي. */
const BARE_SIGN = /^[^\p{L}\p{N}\s]{1,2}$/u;

/**
 * سطر من الشاشة العادية في الوضع اليميني (الوضع الوحيد): السطر فقرة يمين-يسار يرتّبها المتصفح، وقطعه من bidi.ts:
 * جزيرة يسارية معزولة لكل مقطع بلا عربي، وصناديق تُقلب بصرياً (transform) فيبقى نصها الأصلي للنسخ، وما عداهما
 * نص جارٍ. المؤشر span حول حرف خانته؛ وبعد آخر النص يوضع في آخر الجزيرة إن انتهى السطر بها (حيث يظهر الحرف
 * اللاتيني التالي)، وإلا في آخر الفقرة (حيث يظهر الحرف العربي التالي). ما ليس من نص السطر (فراغات المؤشر،
 * علامات الاتجاه) يحمل data-x كي لا يُحسب عند تحويل موضع الفأرة إلى خانة.
 */
function FlowRow({ line, cursor, cw, height, block, cols, decor }: RowProps) {
  const runs = line?.runs ?? [];
  const layout = rowLayout(line);
  const { text, starts, end } = layout;
  const marks = findMarks(text, decor);
  const at = cursorRange(runs, starts, cursor);
  const right = rightPromptOf(line, cursor, cols);
  // مع محث أيمن: ما قبله هو سطر الإدخال، والمؤشر «بعد آخره» إن لم يكن على حرف منه
  const mainEnd = right ? right.mainEnd : text.length;
  const mainEndCol = right ? cellOfOffset(runs, starts, mainEnd) : end;
  const inside = at !== null && at[0] < mainEnd ? at : null;
  const tail = cursor !== null && inside === null;
  const gapCells = tail ? Math.max(0, cursor - mainEndCol) : 0;
  const gap = " ".repeat(gapCells);

  /** الجزء [from, to) من المقطع اللوني run، بألوانه وعلاماته والمؤشر إن وقع فيه. */
  const part = (run: number, from: number, to: number, key: string) => {
    const a = starts[run] + from;
    const b = starts[run] + to;
    const { width: _width, ...style } = runStyle(runs[run], cw);
    void _width;
    const here = inside !== null && inside[0] >= a && inside[0] < b;
    return (
      <span key={key} style={style}>
        {here
          ? <>{slice(text, a, inside[0], marks, "a")}<span className="tcur">{text.slice(inside[0], Math.min(inside[1], b))}</span>{slice(text, Math.min(inside[1], b), b, marks, "b")}</>
          : slice(text, a, b, marks, "a")}
      </span>
    );
  };

  const rowStyle = { height, lineHeight: `${height}px` };
  // سطر يساري خالص: جزيرة واحدة بعرض كتلته (المسافات البادئة داخلها)
  if (block > 0 && !right) {
    return (
      <div className="trow trow-rtl" style={rowStyle}>
        <span className="tisle tblock" style={{ minWidth: block * cw }}>
          {runs.map((run, i) => part(i, 0, run.t.length, String(i)))}
          {tail && <span data-x="">{gap}{CURSOR}</span>}
        </span>
      </div>
    );
  }

  /** قطع جزء من السطر، ومعها المؤشر إن كان بعد آخرها. */
  const render = (source: Piece[], withTail: boolean, keyBase: string) => {
    let pieces = source;
    let solid = pieces.length - 1;
    while (solid >= 0 && pieces[solid].text.trim() === "") solid--;
    const island = solid >= 0 && pieces[solid].kind === "island";
    // سطر المؤشر المنتهي بجزيرة: الفراغات بعدها تتبعها، فيبقى المؤشر بعد «echo » حيث يظهر الحرف اللاتيني التالي
    if (cursor !== null && island && solid < pieces.length - 1) {
      const rest = pieces.slice(solid + 1);
      const merged: Piece = {
        ...pieces[solid],
        text: pieces[solid].text + rest.map((p) => p.text).join(""),
        spans: [...pieces[solid].spans, ...rest.flatMap((p) => p.spans)],
      };
      pieces = [...pieces.slice(0, solid), merged];
    }
    const inIsland = withTail && island;
    // بعد جزيرة تنتهي بفراغ لا يُعرف اتجاه الحرف التالي: المؤشر في الجزيرة (للاتيني)، ومؤشر ثانوي رفيع في آخر
    // الفقرة حيث سيظهر الحرف إن كان عربياً، فلا يفاجئ الانتقال
    const undecided = inIsland && (gapCells > 0 || /\s$/.test(pieces[solid].text));
    const lastRun = runs[runs.length - 1];
    const bare = withTail && !inIsland && gapCells === 0 && !right && lastRun !== undefined && runs.length > 1 && BARE_SIGN.test(lastRun.t);
    const afterSign = (p: number) => p > 0 && pieces[p - 1].sign === true && !/^\s/.test(pieces[p].text);
    return (
      <>
        {pieces.map((piece, p) => {
          const key = `${keyBase}${p}`;
          const content = piece.spans.map((s, k) => part(s.run, s.from, s.to, `${key}-${k}`));
          const style = afterSign(p) ? { marginRight: cw } : undefined;
          if (piece.kind === "island") {
            return <span key={key} className="tisle" style={style}>{content}{inIsland && p === solid && <span data-x="">{gap}{CURSOR}</span>}</span>;
          }
          if (piece.kind === "box") return <span key={key} className="tflip" style={style}>{content}</span>;
          return style ? <span key={key} style={style}>{content}</span> : content;
        })}
        {undecided && <span className="tcur2" data-x="" title="The next character appears here if it is Arabic" />}
        {withTail && !inIsland && (
          <span data-x="" style={bare || (solid >= 0 && pieces[solid].sign && gapCells === 0) ? { marginRight: cw } : undefined}>{gap}{RLM}{CURSOR}{RLM}</span>
        )}
      </>
    );
  };

  if (right) {
    const texts = runs.map((r) => r.t);
    // الفراغ بين سطر الإدخال والمحث الأيمن: ما بقي منه بعد خانات المؤشر، فيبقى المحث الأيمن عند الحافة اليسرى
    const used = tail ? gapCells + 1 : 0;
    const between = Math.max(1, cellOfOffset(runs, starts, right.from) - mainEndCol - used);
    return (
      <div className="trow trow-rtl" style={rowStyle}>
        {render(layoutPart(texts, 0, right.mainEnd), tail, "m")}
        <span data-x="">{" ".repeat(between)}</span>
        <span className="tright">{render(layoutPart(texts, right.from, text.length), false, "r")}</span>
      </div>
    );
  }
  return <div className="trow trow-rtl" style={rowStyle}>{render(layout.pieces, tail, "p")}</div>;
}

// منذ 0.6.0 (الواجهة الإنجليزية) الشاشة العادية شبكة يسارية كالشاشة البديلة: كل مقطع لوني صندوق بعرض خلاياه، والمتصفح
// يرتّب الحروف العربية داخل المقطع (ناتج برنامج يطبع نصاً عربياً). FlowRow (الوضع اليميني) باقٍ لمن يعيده.
const Row = memo((props: RowProps) => <GridRow {...props} />);
void FlowRow;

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
  onSize: (cols: number, rows: number) => void;
  /** اختصارات تخص اللوحة لا الطرفية: يرجع true إن عالج المفتاح. */
  onShortcut?: (e: React.KeyboardEvent) => boolean;
  /** يُبلَّغ إن كان الخط المختار لا يعرض الحروف العربية بعرض الخلية (فتختل الأعمدة). */
  onFontCheck?: (arabicFits: boolean) => void;
}

/** سجل ما وصل حقل الإدخال من نص (لتشخيص أي إدخال لم يرسله أحد): آخر 200 حدث. */
export const inputLog: { data: string; trusted: boolean; at: number }[] = [];

export function TerminalView({ id, screen, fontFamily, fontSize, extension, onLink, search, onSize, onShortcut, onFontCheck }: TerminalViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const arabicProbe = useRef<HTMLSpanElement>(null);
  const [cell, setCell] = useState({ cw: 9, lh: 19 });
  const modes = useRef({ applicationCursor: false, bracketedPaste: false, mouse: "", alternate: false });
  const pressed = useRef(-1);
  /** تركيب نص جارٍ (IME)، وآخر نص أُرسل عند انتهاء تركيب (لمنع تكراره). */
  const composing = useRef(false);
  const justComposed = useRef<string | null>(null);

  // سجل التصحيح الاختياري (MEEM_DEBUG_INPUT): كل حدث إدخال يصل هذا العارض، قبل أي معالجة
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let off = () => {};
    let cancelled = false;
    void inputDebugFile().then((file) => {
      if (!file || cancelled) return;
      const record = (e: Event) => debugInput(describeEvent(e));
      for (const type of DEBUG_EVENTS) el.addEventListener(type, record, true);
      off = () => { for (const type of DEBUG_EVENTS) el.removeEventListener(type, record, true); };
    });
    return () => { cancelled = true; off(); };
  }, []);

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

  /**
   * خلية الشبكة تحت مؤشر الفأرة. في الشاشة البديلة (يسار-يمين) العمود المرئي هو عمود الشبكة. في الشاشة العادية
   * (الوضع اليميني) يُسأل المتصفح عن الحرف تحت النقطة ثم يُحوَّل موضعه في نص السطر إلى عمود خانته المنطقي.
   */
  const cellAt = (e: { clientX: number; clientY: number }) => {
    const screenEl = box.current!.querySelector(".tscreen")!;
    const rect = screenEl.getBoundingClientRect();
    const row = Math.max(0, Math.floor((e.clientY - rect.top) / cell.lh));
    const gridCol = Math.max(0, Math.floor((e.clientX - rect.left) / cell.cw));
    const rowEl = screenEl.children[row] as HTMLElement | undefined;
    const line = lines[row];
    if (modes.current.alternate || !rowEl) return { col: gridCol, row };
    const cols = screen?.cols ?? 1;
    const clamp = (col: number) => Math.max(0, Math.min(cols - 1, col));
    // سطر فارغ: الخانة الأولى عند الحافة اليمنى
    if (!line || line.runs.length === 0) return { col: clamp(Math.floor((rect.right - e.clientX) / cell.cw)), row };
    const layout = rowLayout(line);
    // كتلة يسارية: شبكة يسارية داخل الكتلة
    const blockEl = rowEl.querySelector<HTMLElement>(".tblock");
    if (blockEl) return { col: clamp(Math.floor((e.clientX - blockEl.getBoundingClientRect().left) / cell.cw)), row };
    const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const node = caret?.startContainer;
    const extra = (n: Node | null | undefined) => !n || !rowEl.contains(n) || Boolean((n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest("[data-x]"));
    if (caret && node && node.nodeType === 3 && !extra(node)) {
      // موضع الحرف في نص السطر: مجموع أطوال نصوص السطر قبله (عدا ما ليس من نصه)
      let offset = 0;
      const walker = document.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && n !== node; n = walker.nextNode()) if (!extra(n)) offset += n.textContent!.length;
      // المتصفح يعطي أقرب حدّ بين حرفين: الحرف المقصود هو الذي تقع النقطة داخل مستطيله
      const length = node.textContent!.length;
      let index = Math.min(caret.startOffset, length - 1);
      for (const k of [caret.startOffset, caret.startOffset - 1]) {
        if (k < 0 || k >= length) continue;
        const probe = document.createRange();
        probe.setStart(node, k);
        probe.setEnd(node, k + 1);
        const r = probe.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right) { index = k; break; }
      }
      return { col: clamp(cellOfOffset(line.runs, layout.starts, offset + index)), row };
    }
    // يسار آخر النص (الفقرة يمينية): خانات فارغة بعد نهاية السطر
    const content = document.createRange();
    content.selectNodeContents(rowEl);
    return { col: clamp(layout.end + Math.max(0, Math.floor((content.getBoundingClientRect().left - e.clientX) / cell.cw))), row };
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

  const grid = screen?.alternate ?? false;
  const blocks = grid ? [] : blockWidths(lines, cursorRow, cursorCol, screen?.cols ?? 0);

  return (
    <div
      ref={box}
      className="tbox"
      tabIndex={-1}
      style={{ fontSize, fontFamily }}
      data-testid="terminal-view"
      data-mouse={screen?.mouse ?? ""}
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
          const native = e.nativeEvent as InputEvent;
          // أثناء تركيب نص (IME، مفاتيح ميتة) النص المؤقت يتراكم في الحقل ولا يُرسل؛ يُرسل مرة عند انتهاء التركيب
          if (composing.current || native.isComposing) return;
          // WebKit يُدرج النص المركَّب بعد compositionend ويطلق input ثانياً به: أُرسل للتو، فلا يُكرَّر
          if (native.inputType === "insertFromComposition" || (justComposed.current !== null && el.value === justComposed.current)) {
            debugInput(`skip duplicate-after-composition value=${JSON.stringify(el.value)}`);
            justComposed.current = null;
            el.value = "";
            return;
          }
          inputLog.push({ data: el.value, trusted: native.isTrusted, at: Date.now() });
          if (inputLog.length > 200) inputLog.shift();
          send(el.value);
          el.value = "";
        }}
        onCompositionStart={() => { composing.current = true; justComposed.current = null; }}
        onCompositionEnd={(e) => {
          const el = e.currentTarget;
          composing.current = false;
          const text = e.data || el.value;
          send(text);
          el.value = "";
          justComposed.current = text || null;
          window.setTimeout(() => { justComposed.current = null; }, 120);
        }}
        // نص بقي في الحقل دون أن يُرسل (تركيب أُلغي) لا يُحمل إلى ما بعد فقد التركيز: يُهمل ولا يظهر لاحقاً في غير وقته
        onBlur={(e) => {
          if (e.currentTarget.value) debugInput(`drop stale-on-blur value=${JSON.stringify(e.currentTarget.value)}`);
          e.currentTarget.value = "";
          composing.current = false;
        }}
        onPaste={(e) => { e.preventDefault(); paste(e.clipboardData.getData("text")); }}
      />
      <div className="tscreen" dir="ltr">
        {lines.map((line, y) => (
          <Row
            key={y} line={line} cursor={y === cursorRow ? cursorCol : null} cw={cell.cw} height={cell.lh}
            grid={grid} block={grid ? 0 : blocks[y]} cols={screen?.cols ?? 0} decor={stableDecor.current.value}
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
