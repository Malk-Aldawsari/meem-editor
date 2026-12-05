// مخطط الملف: الهياكل وحقولها، الدوال ومعاملاتها، والمتغيرات بأنواعها المكتوبة — استنباط سطري بسيط
// (لا تحليل كامل) يكفي للإكمال: أسماء الهياكل في موضع النوع، والحقول بعد النقطة.
// كلمات اللغة كلها من جداول المجمّع (LanguageTables)؛ لا كلمة مكتوبة هنا.
import { LanguageTables } from "./info";

export interface FieldInfo {
  name: string;
  /** النوع كما كُتب (قائمة[نص])، أو null إن لم يُكتب. */
  type: string | null;
}

export interface StructInfo {
  name: string;
  fields: FieldInfo[];
}

/** تعداد معرَّف في الملف: أعضاؤه بترتيبها، وحمولة كل عضو إن كانت (الاتحاد الموسوم، 0.15: دائرة(نق كسر64)). */
export interface EnumInfo {
  name: string;
  members: { name: string; fields: FieldInfo[] }[];
}

export interface FunctionInfo {
  name: string;
  params: FieldInfo[];
  returns: string | null;
}

export interface VariableInfo {
  name: string;
  kind: "variable" | "constant" | "parameter" | "loop" | "global";
  type: string | null;
  /** التعبير المسند عند أول تعريف (يُستنبط منه النوع إن لم يُكتب). */
  value: string | null;
  /** لمتغير الحلقة: المجموعة التي يمر عليها. */
  iterable: string | null;
}

export interface ImportInfo {
  /** الاسم الذي تُعرف به الوحدة في الملف: الاسم البديل إن وُجد، وإلا اسم الملف بلا مجلدات ولا امتداد. */
  module: string;
  /** ما كُتب بعد كلمة الاستيراد، بلا علامتي التنصيص (اسم، أو مسار نسبي). */
  spec: string;
  quoted: boolean;
}

export interface Outline {
  structs: Map<string, StructInfo>;
  enums: Map<string, EnumInfo>;
  functions: Map<string, FunctionInfo>;
  variables: Map<string, VariableInfo>;
  imports: ImportInfo[];
}

const OPEN = "([{";
const CLOSE = ")]}";

/** السطر بلا تعليقه (مع احترام النصوص). */
export function stripComment(line: string, comment: string): string {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (line.startsWith(comment, i)) return line.slice(0, i);
  }
  return line;
}

/**
 * النص نفسه وقد صار كل تعليق كتلة (متداخل) وسطر «#!» الأول فراغاتٍ بطوله، والأسطر في مواضعها: كل موضع فيه كما في الأصل.
 * ما بين علامتي التنصيص لا يُمسّ (فيه «/*» نصاً). تعليق السطر تتركه هذه وتحذفه stripComment.
 */
export function blankBlockComments(text: string, tables: LanguageTables): string {
  const block = tables.info.block_comment;
  if (!block) return text;
  const out = text.split("");
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== "\n") out[i] = " ";
  };
  let i = 0;
  if (block.shebang && text.startsWith(block.shebang)) {
    const end = text.indexOf("\n");
    blank(0, end < 0 ? text.length : end);
    i = end < 0 ? text.length : end;
  }
  const quote = tables.info.string.quote;
  const charQuote = tables.info.string.char_quote;
  const line = tables.info.comment;
  while (i < text.length) {
    const ch = text[i];
    if (ch === quote || ch === charQuote) {
      // نص أو رمز إلى إغلاقه في السطر نفسه
      let j = i + 1;
      while (j < text.length && text[j] !== ch && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      i = j + 1;
    } else if (text.startsWith(line, i)) {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
    } else if (text.startsWith(block.open, i)) {
      const start = i;
      let depth = 1;
      i += block.open.length;
      while (i < text.length && depth > 0) {
        if (text.startsWith(block.close, i)) {
          depth--;
          i += block.close.length;
        } else if (block.nested && text.startsWith(block.open, i)) {
          depth++;
          i += block.open.length;
        } else i++;
      }
      blank(start, i);
    } else i++;
  }
  return out.join("");
}

/** يقسم عند الفاصل في المستوى الأعلى فقط (خارج الأقواس والنصوص). */
export function splitTop(text: string, separator = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch)) depth--;
    else if (ch === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/** موضع القوس المغلق المقابل للقوس المفتوح عند open، أو -1. */
export function matchingClose(text: string, open: number): number {
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch) && --depth === 0) return i;
  }
  return -1;
}

export interface ParsedType {
  head: string;
  args: string[];
}

/** قاموس[نص, مؤشر[لاعب]] ← { head: قاموس, args: [نص, مؤشر[لاعب]] } */
export function parseType(text: string): ParsedType {
  const t = text.trim();
  const open = t.indexOf("[");
  if (open < 0 || !t.endsWith("]")) return { head: t, args: [] };
  return { head: t.slice(0, open).trim(), args: splitTop(t.slice(open + 1, -1)) };
}

/** نوع ما بداخل حاوية أو ما يشير إليه مؤشر: آخر وسيط ليس عدداً (قائمة[ن]←ن، قاموس[م, ق]←ق، مصفوفة[ن, 3]←ن). */
export function elementType(type: string | null): string | null {
  if (!type) return null;
  const args = parseType(type).args.filter((a) => !/^[0-9٠-٩۰-۹]+$/.test(a));
  return args.length ? args[args.length - 1] : null;
}

export function buildOutline(source: string, tables: LanguageTables): Outline {
  const text = blankBlockComments(source, tables);
  const id = `${tables.identChars}+`;
  const leadingWord = new RegExp(`^(${id})`);
  const typeAtStart = new RegExp(`^(${id}(?:\\.${id})?)[ \\t]*`);       // اسم، أو مؤهَّل بوحدته: شكل1.نقطة
  const comment = tables.info.comment;
  const outline: Outline = { structs: new Map(), enums: new Map(), functions: new Map(), variables: new Map(), imports: [] };
  const extension = tables.info.file_extension ?? "";
  const quote = tables.info.string.quote;

  /** يقرأ نوعاً من أول النص (اسم ثم وسائط اختيارية بين قوسين مربعين) ويرجعه مع الباقي. */
  const readType = (source: string): [string | null, string] => {
    // «!» قبل النوع (دالة قد تفشل): النوع عند النجاح هو ما بعدها
    if (source.startsWith("!")) return readType(source.slice(1).trim());
    // نوع الصف (0.14):  (خارج عدد64, باقي عدد64)  وقد يتبعه «؟»
    if (source.startsWith("(")) {
      const close = matchingClose(source, 0);
      if (close < 0) return [null, source];
      const end = source[close + 1] === "?" ? close + 2 : close + 1;
      return [source.slice(0, close + 1).replace(/\s+/g, " "), source.slice(end).trim()];
    }
    const m = typeAtStart.exec(source);
    if (!m || tables.keywords.has(m[1]) || /^[0-9٠-٩۰-۹]/.test(m[1])) return [null, source];
    let end = m[1].length;
    if (source[m[0].length] === "[") {
      const close = matchingClose(source, m[0].length);
      if (close < 0) return [null, source];
      end = close + 1;
    }
    return [source.slice(0, end).replace(/\s+/g, " "), source.slice(end).trim()];
  };

  /** «اسم [نوع]» ← حقل أو معامل. */
  const nameAndType = (source: string): FieldInfo | null => {
    const m = leadingWord.exec(source.trim());
    if (!m) return null;
    const [type] = readType(source.trim().slice(m[1].length).trim());
    return { name: m[1], type };
  };

  const addVariable = (v: VariableInfo) => {
    const known = outline.variables.get(v.name);
    // أول تعريف يبقى، إلا إن جاء لاحقاً تصريح بنوع مكتوب
    if (!known || (!known.type && v.type)) outline.variables.set(v.name, v);
  };

  let struct: StructInfo | null = null;
  let structIndent = -1;
  let enumDef: EnumInfo | null = null;
  let enumIndent = -1;

  for (const raw of text.split("\n")) {
    const code = stripComment(raw, comment).trimEnd();
    if (code.trim() === "") continue;
    const indent = code.length - code.trimStart().length;
    let rest = code.trim();

    if (struct && indent > structIndent) {
      const field = nameAndType(rest);
      if (field) struct.fields.push(field);
      continue;
    }
    struct = null;
    // عضو تعداد في جسمه:  احمر   أو  تم = 200   أو (الاتحاد الموسوم)  دائرة(نق كسر64)
    if (enumDef && indent > enumIndent) {
      const member = leadingWord.exec(rest)?.[1];
      if (member) {
        const tail = rest.slice(member.length).trim();
        const close = tail.startsWith("(") ? matchingClose(tail, 0) : -1;
        const fields = close > 0 ? splitTop(tail.slice(1, close)).map(nameAndType).filter((f): f is FieldInfo => f !== null) : [];
        enumDef.members.push({ name: member, fields });
      }
      continue;
    }
    enumDef = null;

    let first = leadingWord.exec(rest)?.[1];
    if (!first) continue;
    let afterFirst = rest.slice(first.length).trim();

    // استورد مكتبه [باسم م]   أو   استورد "ادوات/نصوص" [باسم ن]
    if (tables.importWords.has(first)) {
      let spec: string;
      let tail: string;
      const quoted = afterFirst.startsWith(quote);
      if (quoted) {
        const close = afterFirst.indexOf(quote, 1);
        if (close < 0) continue;
        spec = afterFirst.slice(1, close);
        tail = afterFirst.slice(close + 1).trim();
      } else {
        spec = leadingWord.exec(afterFirst)?.[1] ?? "";
        tail = afterFirst.slice(spec.length).trim();
      }
      if (spec === "") continue;
      const aliasWord = leadingWord.exec(tail)?.[1];
      const alias = aliasWord && tables.aliasWords.has(aliasWord) ? leadingWord.exec(tail.slice(aliasWord.length).trim())?.[1] : undefined;
      const base = spec.slice(spec.lastIndexOf("/") + 1);
      const module = alias ?? (extension && base.endsWith(extension) ? base.slice(0, -extension.length) : base);
      outline.imports.push({ module, spec, quoted });
      continue;
    }
    // «خاص» قبل تعريف: التعريف نفسه كأي تعريف في الملف
    const afterWord = leadingWord.exec(afterFirst)?.[1];
    if (tables.modifierWords.has(first) && afterWord && (tables.definitionWords.has(afterWord) || tables.constWords.has(afterWord))) {
      rest = afterFirst;
      first = afterWord;
      afterFirst = rest.slice(first.length).trim();
    }

    // تصريح دالة خارجية: خارجي ["مكتبة"] داله جذر(س كسر) كسر باسم "sqrt" — تدخل المخطط كأي دالة
    if (tables.externWords.has(first)) {
      let inner = afterFirst;
      if (inner.startsWith(quote)) inner = inner.slice(Math.max(inner.indexOf(quote, 1), 0) + 1).trim();
      const second = leadingWord.exec(inner)?.[1];
      if (second && tables.definitionWords.has(second)) {
        first = second;
        afterFirst = inner.slice(second.length).trim();
      }
    }
    if (tables.definitionWords.has(first)) {
      const name = leadingWord.exec(afterFirst)?.[1];
      if (!name) continue;
      let tail = afterFirst.slice(name.length).trim();
      // معاملات النوع بعد الاسم (الدوال المعمَّمة، 0.15):  داله اكبر[ن](ا ن, ب ن) ن:
      if (tail.startsWith("[")) {
        const end = matchingClose(tail, 0);
        if (end > 0) tail = tail.slice(end + 1).trim();
      }
      // تعداد اسم[معاملات]: [عرض]   ثم عضو في كل سطر
      if (tables.enumWords.has(first)) {
        enumDef = { name, members: [] };
        enumIndent = indent;
        outline.enums.set(name, enumDef);
        continue;
      }
      if (!tables.structWords.has(first)) {
        if (!tail.startsWith("(")) continue;
        const close = matchingClose(tail, 0);
        if (close < 0) continue;
        const params = splitTop(tail.slice(1, close)).map(nameAndType).filter((p): p is FieldInfo => p !== null);
        const [returns] = readType(tail.slice(close + 1).trim());
        outline.functions.set(name, { name, params, returns });
        for (const p of params) addVariable({ name: p.name, kind: "parameter", type: p.type, value: null, iterable: null });
      } else {
        struct = { name, fields: [] };
        structIndent = indent;
        outline.structs.set(name, struct);
      }
      continue;
    }

    if (tables.loopWords.has(first)) {
      const name = leadingWord.exec(afterFirst)?.[1];
      const afterName = name ? afterFirst.slice(name.length).trim() : "";
      const separator = leadingWord.exec(afterName)?.[1];
      if (name && separator && tables.loopSeparators.has(separator)) {
        const iterable = afterName.slice(separator.length).trim().replace(/:.*$/, "").trim();
        addVariable({ name, kind: "loop", type: null, value: null, iterable });
      }
      continue;
    }

    const kw = tables.keywords.get(first);
    if (kw && tables.globalWords.has(first) && afterFirst !== "" && !afterFirst.startsWith("=")) {
      for (const name of splitTop(afterFirst)) addVariable({ name, kind: "global", type: null, value: null, iterable: null });
      continue;
    }
    let kind: VariableInfo["kind"] = "variable";
    if (tables.constWords.has(first)) {
      kind = "constant";
      rest = afterFirst;
    } else if (kw && !kw.contextual) {
      continue;                       // جملة تحكم أو قفز: لا تعريف فيها
    }

    const name = leadingWord.exec(rest)?.[1];
    if (!name) continue;
    const [type, afterType] = readType(rest.slice(name.length).trim());
    const assign = /^=(?!=)\s*(.*)$/.exec(afterType);
    if (assign) addVariable({ name, kind, type, value: assign[1].trim(), iterable: null });
    else if (type && afterType === "") addVariable({ name, kind, type, value: null, iterable: null });
  }
  return outline;
}

/**
 * التعبير الذي تنتهي به السلسلة قبل النقطة: اسم، أو استدعاء، مع فهرسات وحقول متتابعة.
 *   «اطبع(نقاط[1].موقع» ← «نقاط[1].موقع»
 */
export function expressionBefore(text: string, tables: LanguageTables): string {
  const identChar = new RegExp(tables.identChars);
  let i = text.length;
  for (;;) {
    while (i > 0 && (text[i - 1] === ")" || text[i - 1] === "]")) {
      // نرجع إلى القوس المفتوح المقابل
      let depth = 0;
      let j = i - 1;
      for (; j >= 0; j--) {
        if (CLOSE.includes(text[j])) depth++;
        else if (OPEN.includes(text[j]) && --depth === 0) break;
      }
      if (j < 0) return text.slice(i).trim();
      i = j;
    }
    const end = i;
    while (i > 0 && identChar.test(text[i - 1])) i--;
    if (i === end) break;
    if (i > 0 && text[i - 1] === ".") i--;
    else break;
  }
  return text.slice(i).trim();
}

/** الهيكل الذي يوصل إليه النوع: الهيكل نفسه، أو ما يشير إليه مؤشر (فك تلقائي لمستوى واحد). */
/** حقول نوع صف «(اسم نوع, ...)» بأسمائها وأنواعها؛ [] لغير الصف. */
export function tupleFields(type: string | null, tables: LanguageTables): FieldInfo[] {
  if (!type || !type.startsWith("(")) return [];
  const close = matchingClose(type, 0);
  if (close < 0) return [];
  const pair = new RegExp(`^(${tables.identChars}+)[ \\t]+(.+)$`);
  return splitTop(type.slice(1, close)).flatMap((part) => {
    const m = pair.exec(part.trim());
    return m ? [{ name: m[1], type: m[2].trim() }] : [];
  });
}

export function structOf(type: string | null, outline: Outline): StructInfo | null {
  if (!type) return null;
  const direct = outline.structs.get(parseType(type).head);
  if (direct) return direct;
  const inner = elementType(type);
  return inner ? outline.structs.get(parseType(inner).head) ?? null : null;
}

/** نوع تعبير بسيط (اسم / استدعاء / فهرسة / حقل) كما يُستنبط من المخطط؛ null إن تعذّر. */
export function typeOfExpression(expr: string, outline: Outline, tables: LanguageTables, depth = 0): string | null {
  const source = expr.trim();
  if (depth > 8 || source === "") return null;
  let name = new RegExp(`^${tables.identChars}+`).exec(source)?.[0];
  if (!name) return null;
  let rest = source.slice(name.length).trim();
  let type: string | null = null;
  // عضو وحدة مستوردة: مكتبه.دالة(...) أو شكل1.نقطة(...) — يُبحث عنه باسمه المؤهَّل
  if (outline.imports.some((imp) => imp.module === name)) {
    const member = new RegExp(`^\\.[ \\t]*(${tables.identChars}+)`).exec(rest);
    if (!member) return null;
    name = `${name}.${member[1]}`;
    rest = rest.slice(member[0].length).trim();
  }

  // هيكل معمَّم بوسائط نوع صريحة (0.15):  زوج[نص, كسر64](...)  نوعه زوج[نص, كسر64]
  let typeArgs = "";
  if (rest.startsWith("[") && outline.structs.has(name)) {
    const close = matchingClose(rest, 0);
    if (close > 0 && rest.slice(close + 1).trimStart().startsWith("(")) {
      typeArgs = rest.slice(0, close + 1);
      rest = rest.slice(close + 1).trimStart();
    }
  }
  if (rest.startsWith("(")) {
    const close = matchingClose(rest, 0);
    if (close < 0) return null;
    const args = splitTop(rest.slice(1, close));
    rest = rest.slice(close + 1).trim();
    const fn = outline.functions.get(name);
    if (fn) type = fn.returns;
    else if (outline.structs.has(name)) type = name + typeArgs;
    // دالة مدمجة بوسيط واحد (جديد، محتوى، نسخ): نوعها يتبع وسيطها، والنقطة تفك المؤشر إن لزم
    else if (tables.builtins.has(name) && args.length === 1) type = typeOfExpression(args[0], outline, tables, depth + 1);
  } else {
    const v = outline.variables.get(name);
    if (!v) return null;
    if (v.type) type = v.type;
    else if (v.iterable) type = elementType(typeOfExpression(v.iterable, outline, tables, depth + 1));
    else if (v.value) type = typeOfExpression(v.value, outline, tables, depth + 1);
  }

  while (type && rest !== "") {
    if (rest.startsWith("[")) {
      const close = matchingClose(rest, 0);
      if (close < 0) return null;
      type = elementType(type);
      rest = rest.slice(close + 1).trim();
    } else if (rest.startsWith(".")) {
      const field = new RegExp(`^\\.[ \\t]*(${tables.identChars}+)`).exec(rest);
      if (!field) return null;
      type = structOf(type, outline)?.fields.find((f) => f.name === field[1])?.type ?? null;
      rest = rest.slice(field[0].length).trim();
    } else {
      return null;
    }
  }
  return type;
}
