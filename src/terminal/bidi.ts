// الوضع اليميني للطرفية: كل سطر من الشاشة العادية فقرة يمين-يسار يرتّبها المتصفح، مع تقسيمه إلى قطع:
//   island  مقطع متصل بلا حرف عربي («ls -d /usr/*»، «geef@parrot»، مسار فيه لاتيني): جزيرة يسارية معزولة
//           (direction: ltr; unicode-bidi: isolate) فلا تنتقل علامات الترقيم في أوله إلى آخره.
//   box     رموز الصناديق والأسهم (┌─ └──╼): تُعرض مقلوبة بصرياً (والنص في الصفحة يبقى الأصلي، فيُنسخ كما هو).
//   flow    العربي وما بينه من أرقام وعلامات: يُترك لخوارزمية BiDi في الفقرة اليمينية.

export type PieceKind = "island" | "box" | "flow";

export interface Span {
  /** رقم المقطع اللوني (run) في السطر، والمدى داخل نصه بوحدات UTF-16. */
  run: number;
  from: number;
  to: number;
}

export interface Piece {
  kind: PieceKind;
  /** موضع القطعة في نص السطر كله، ونصها. */
  start: number;
  text: string;
  spans: Span[];
  /** علامة المحث («$» ملتصقة بما يُكتب بعدها، كمحث باروت): قطعة مستقلة، وما بعدها يُفصل عنها بفراغ مرئي. */
  sign?: boolean;
}

const ARABIC = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const BOX = /[←-⇿─-▟■-◿-]/;
const LETTER = /\p{L}/u;
const OPENERS = /[[({<"'`«]/;

type TokenKind = "L" | "A" | "N" | "S" | "B";
interface Token { kind: TokenKind; from: number; to: number; detached?: boolean }

/** يقسم نص السطر (نصوص مقاطعه اللونية بترتيبها) إلى قطع العرض. */
export function layoutRow(texts: string[]): Piece[] {
  const row = texts.join("");
  if (row === "") return [];
  // بداية كل مقطع لوني في نص السطر
  const starts: number[] = [];
  let at = 0;
  for (const t of texts) {
    starts.push(at);
    at += t.length;
  }
  const runOf = (i: number) => {
    let r = starts.length - 1;
    while (r > 0 && starts[r] > i) r--;
    return r;
  };

  // 1) رموز: فراغات، صناديق، وكلمات (ما بين فراغين أو صندوقين)
  const tokens: Token[] = [];
  const chars = Array.from(row);
  let i = 0;
  let pos = 0;
  const cls = (c: string) => (/\s/.test(c) ? "S" : BOX.test(c) ? "B" : "W");
  while (i < chars.length) {
    const kind = cls(chars[i]);
    const from = pos;
    let hasA = false;
    let hasL = false;
    let firstStrong = -1;
    while (i < chars.length && cls(chars[i]) === kind) {
      const c = chars[i];
      if (kind === "W") {
        const arabic = ARABIC.test(c);
        const letter = !arabic && LETTER.test(c);
        if (firstStrong < 0 && (arabic || letter)) firstStrong = pos;
        hasA ||= arabic;
        hasL ||= letter;
      }
      pos += c.length;
      i++;
    }
    if (kind !== "W") {
      tokens.push({ kind: kind as TokenKind, from, to: pos });
      continue;
    }
    // علامة في أول الكلمة من مقطع لوني غير مقطع حروفها (علامة المحث «$» قبل ما يُكتب): تُفصل عنها،
    // إلا إن كانت قوساً أو علامة اقتباس تخص الكلمة
    let wordFrom = from;
    if ((hasL || hasA) && firstStrong > from && runOf(from) !== runOf(firstStrong) && !OPENERS.test(row.slice(from, firstStrong))) {
      const cut = Math.min(firstStrong, starts[runOf(from) + 1] ?? firstStrong);
      tokens.push({ kind: "N", from, to: cut, detached: true });
      wordFrom = cut;
    }
    tokens.push({ kind: hasL ? "L" : hasA ? "A" : "N", from: wordFrom, to: pos });
  }

  // سطر بلا حرف ولا صندوق (أرقام وعلامات فقط): جزيرة يسارية واحدة
  const strong = tokens.some((t) => t.kind === "L" || t.kind === "A" || t.kind === "B");
  const ranges: { kind: PieceKind; from: number; to: number }[] = [];
  const push = (kind: PieceKind, from: number, to: number) => {
    if (to <= from) return;
    const last = ranges[ranges.length - 1];
    if (last && last.kind === kind && kind !== "island" && last.to === from) last.to = to;
    else ranges.push({ kind, from, to });
  };
  if (!strong) {
    const first = tokens.find((t) => t.kind !== "S");
    const lastToken = [...tokens].reverse().find((t) => t.kind !== "S");
    if (first && lastToken) {
      push("flow", 0, first.from);
      push("island", first.from, lastToken.to);
      push("flow", lastToken.to, row.length);
    } else push("flow", 0, row.length);
    return pieces(row, ranges, starts, []);
  }

  // 2) تجميع: الجزيرة تمتد على الكلمات اللاتينية المتتالية وما بينها من فراغات وعلامات وأرقام
  let islandFrom = -1;
  let islandTo = -1;          // نهاية آخر كلمة لاتينية (أو علامة ملحقة بها)
  let pending: Token[] = [];  // فراغات وعلامات منذ آخر كلمة قوية
  let flowFrom = 0;           // بداية ما لم يُصدر بعد من النص الجاري
  const closeIsland = () => {
    if (islandFrom < 0) return;
    // العلامات والأرقام بعد آخر كلمة لاتينية تتبع الجزيرة («2>&1»)؛ الفراغات في آخرها لا
    const lastN = [...pending].reverse().find((t) => t.kind === "N");
    if (lastN) islandTo = lastN.to;
    push("island", islandFrom, islandTo);
    flowFrom = islandTo;
    islandFrom = -1;
  };
  for (const t of tokens) {
    if (t.kind === "S" || t.kind === "N") {
      pending.push(t);
      continue;
    }
    if (t.kind === "L") {
      if (islandFrom < 0) {
        // علامات تسبق الكلمة اللاتينية وبينهما فراغ فقط تبدأ الجزيرة معها («* بند»)، إلا علامة المحث المفصولة
        let begin = t.from;
        for (let k = pending.length - 1; k >= 0; k--) {
          if (pending[k].kind === "N" && !pending[k].detached) begin = pending[k].from;
          else if (pending[k].kind === "N") break;
        }
        push("flow", flowFrom, begin);
        islandFrom = begin;
      }
      islandTo = t.to;
      pending = [];
      continue;
    }
    closeIsland();
    push("flow", flowFrom, t.from);
    push(t.kind === "B" ? "box" : "flow", t.from, t.to);
    flowFrom = t.to;
    pending = [];
  }
  closeIsland();
  push("flow", flowFrom, row.length);
  return pieces(row, ranges, starts, tokens.filter((t) => t.detached));
}

type Range = { kind: PieceKind; from: number; to: number; sign?: boolean };

function pieces(row: string, whole: Range[], starts: number[], signs: Token[]): Piece[] {
  // علامة المحث تُفرد قطعة مستقلة من النص الجاري الذي يحويها
  let ranges = whole;
  for (const sign of signs) {
    ranges = ranges.flatMap((r) => (r.kind !== "flow" || sign.from < r.from || sign.to > r.to
      ? [r]
      : [{ ...r, to: sign.from }, { kind: "flow" as const, from: sign.from, to: sign.to, sign: true }, { ...r, from: sign.to }].filter((x) => x.to > x.from)));
  }
  return ranges.map(({ kind, from, to, sign }) => {
    const spans: Span[] = [];
    for (let r = 0; r < starts.length; r++) {
      const runFrom = starts[r];
      const runTo = r + 1 < starts.length ? starts[r + 1] : row.length;
      const a = Math.max(from, runFrom);
      const b = Math.min(to, runTo);
      if (b > a) spans.push({ run: r, from: a - runFrom, to: b - runFrom });
    }
    return { kind, start: from, text: row.slice(from, to), spans, ...(sign ? { sign } : {}) };
  });
}

export interface RightPrompt {
  /** نهاية الجزء الرئيسي من السطر، وبداية المحث الأيمن، في نص السطر. */
  mainEnd: number;
  from: number;
}

/**
 * المحث الأيمن (RPROMPT في zsh): نص في آخر سطر الإدخال يفصله عما قبله فراغ واسع ويصل إلى آخر أعمدة الطرفية،
 * والمؤشر قبله. يُعرض عند الحافة المقابلة (اليسرى) وحده، وما قبله سطر إدخال عادي.
 * cursor: موضع المؤشر في نص السطر؛ endCol: عمود نهاية السطر؛ cols: أعمدة الطرفية.
 */
export function rightPrompt(row: string, cursor: number, endCol: number, cols: number): RightPrompt | null {
  if (endCol < cols - 2) return null;
  let found: RegExpExecArray | null = null;
  const gaps = / {3,}(?=\S)/g;
  for (let m = gaps.exec(row); m; m = gaps.exec(row)) found = m;
  if (!found || found.index === 0 || cursor > found.index + found[0].length - 1) return null;
  if (row.slice(0, found.index).trim() === "") return null;
  return { mainEnd: found.index, from: found.index + found[0].length };
}

/** قطع جزء من السطر [from, to) بإحداثيات السطر كله (لعرض الجزء الرئيسي والمحث الأيمن كلاً على حدة). */
export function layoutPart(texts: string[], from: number, to: number): Piece[] {
  let at = 0;
  const shifts: number[] = [];
  const clipped = texts.map((t) => {
    const a = Math.min(t.length, Math.max(0, from - at));
    const b = Math.min(t.length, Math.max(0, to - at));
    shifts.push(a);
    at += t.length;
    return t.slice(a, b);
  });
  return layoutRow(clipped).map((p) => ({
    ...p, start: p.start + from,
    spans: p.spans.map((s) => ({ run: s.run, from: s.from + shifts[s.run], to: s.to + shifts[s.run] })),
  }));
}

/** هل السطر كله جزيرة يسارية واحدة (ناتج لاتيني أو رقمي بلا عربي)؟ يُرصّ مع جيرانه كتلة واحدة لتتحاذى أعمدته. */
export function isPlainLtr(parts: Piece[]): boolean {
  const solid = parts.filter((p) => p.text.trim() !== "");
  return solid.length === 1 && solid[0].kind === "island";
}
