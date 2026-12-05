// الرموز في الملف: الانتقال إلى التعريف (F12 وCtrl+نقر) وإعادة التسمية (F2). استنباط سطري كالمخطط (outline.ts)، لكن
// بمواضع، وبنطاقين: جسم الدالة، والملف. كلمات اللغة كلها من جداول المجمّع (LanguageTables)؛ لا كلمة مكتوبة هنا.
//
// الحل كما في اللغة: داخل دالة، الاسم معاملٌ لها، أو متغير محلي (أول إسناد له في جسمها، ما لم يُصرَّح به «عام»)، وإلا
// فهو من مستوى الملف: دالة أو هيكل أو تعداد، ثم متغير عام (أول إسناد له خارج الدوال). وبعد النقطة: عضو وحدة مستوردة
// (وحدة.دالة)، أو عضو تعداد (لون.احمر)، أو حقل هيكل حين يُستنبط نوع ما قبلها. واسم بلا تعريف في ملف يستورد وحدات قد
// يكون عضواً في إحداها (يُسأل عنه المجمّع). لا يُحل ما في نص أو تعليق، ولا كلمات اللغة ودوالها المدمجة.
import { LanguageTables } from "./info";
import { Outline, blankBlockComments, buildOutline, expressionBefore, matchingClose, splitTop, stripComment, structOf, tupleFields, typeOfExpression } from "./outline";

export type DefinitionKind =
  | "function" | "struct" | "enum" | "variable" | "constant" | "parameter" | "loop" | "global" | "binding"
  /** حقل في جسم هيكل، وعضو في جسم تعداد. */
  | "field" | "member";

export interface Definition {
  name: string;
  kind: DefinitionKind;
  /** رقم السطر (من 1)، وموضع الاسم بالحروف (from/to إزاحتان في النص كله). */
  line: number;
  from: number;
  to: number;
}

interface FunctionScope {
  def: Definition;
  indent: number;
  /** أول سطر وآخر سطر في الجسم (أرقام من 1). */
  bodyFrom: number;
  bodyTo: number;
  params: Map<string, Definition>;
  locals: Map<string, Definition>;
  globals: Set<string>;
}

export interface DefinitionIndex {
  /** الدوال والهياكل والتعدادات، بأول تعريف لكل اسم. */
  types: Map<string, Definition>;
  /** متغيرات مستوى الملف (خارج الدوال). */
  globals: Map<string, Definition>;
  functions: FunctionScope[];
  /** حقول كل هيكل وأعضاء كل تعداد باسمه. */
  members: Map<string, Map<string, Definition>>;
  /** الكلمات في أجسام الهياكل والتعدادات ومجموعات الأخطاء بموضعها: حقل أو عضو، أو null لاسم في الحمولة أو عضو خطأ. */
  bodyWords: Map<number, Definition | null>;
  /** كل استيراد: اسم الوحدة في الملف، وما كُتب بعد كلمة الاستيراد، وموضع ما يُنقر عليه في سطر الاستيراد. */
  imports: ImportRef[];
}

export interface ImportRef {
  module: string;
  spec: string;
  from: number;
  to: number;
}

const roleWords = (tables: LanguageTables, role: string) =>
  new Set([...tables.keywords.values()].filter((k) => k.role === role).flatMap((k) => [k.word, ...k.aliases]));

export function indexDefinitions(source: string, tables: LanguageTables): DefinitionIndex {
  const text = blankBlockComments(source, tables);
  const ident = new RegExp(`^${tables.identChars}+`);
  const comment = tables.info.comment;
  const quote = tables.info.string.quote;
  const caseWords = roleWords(tables, "case");
  const catchWords = roleWords(tables, "catch");
  const index: DefinitionIndex = { types: new Map(), globals: new Map(), functions: [], members: new Map(), bodyWords: new Map(), imports: [] };
  const extension = tables.info.file_extension ?? "";
  const catchPattern = catchWords.size
    ? new RegExp(`(?:^|[ \\t)])(${[...catchWords].map(escape).join("|")})[ \\t]+(${tables.identChars}+)[ \\t]*:$`)
    : null;

  /** أسماء لا تكون متغيرات: كلمات اللغة غير السياقية، والدوال المدمجة، والثوابت. */
  const reserved = (name: string) => {
    const kw = tables.keywords.get(name);
    return (kw !== undefined && !kw.contextual) || tables.builtins.has(name) || tables.constants.has(name);
  };

  let fn: FunctionScope | null = null;
  /** جسم هيكل أو تعداد أو مجموعة أخطاء: حقول وأعضاء، لا متغيرات. */
  let bodyIndent = -1;
  let body: { owner: string; kind: "struct" | "enum" | "errors" } = { owner: "", kind: "errors" };
  let offset = 0;
  const lines = text.split("\n");

  for (let n = 0; n < lines.length; offset += lines[n].length + 1, n++) {
    const raw = lines[n];
    const code = stripComment(raw, comment).trimEnd();
    if (code.trim() === "") continue;
    const lineNo = n + 1;
    const indent = code.length - code.trimStart().length;

    if (bodyIndent >= 0 && indent > bodyIndent) {
      const word = ident.exec(code.slice(indent))?.[0];
      if (!word) continue;
      const from = offset + indent;
      if (body.kind === "errors") {
        index.bodyWords.set(from, null);
        continue;
      }
      const def: Definition = { name: word, kind: body.kind === "enum" ? "member" : "field", line: lineNo, from, to: from + word.length };
      index.bodyWords.set(from, def);
      const owned = index.members.get(body.owner) ?? new Map<string, Definition>();
      if (!owned.has(word)) owned.set(word, def);
      index.members.set(body.owner, owned);
      // حمولة عضو التعداد  دائرة(نق كسر64، ...): أسماؤها ليست متغيرات في الملف
      const open = indent + word.length;
      if (body.kind === "enum" && code[open] === "(") {
        const close = matchingClose(code, open);
        let partAt = open + 1;
        for (const part of code.slice(open + 1, close < 0 ? code.length : close).split(",")) {
          const lead = part.length - part.trimStart().length;
          if (ident.test(part.trimStart())) index.bodyWords.set(offset + partAt + lead, null);
          partAt += part.length + 1;
        }
      }
      continue;
    }
    bodyIndent = -1;
    if (fn && indent > fn.indent) fn.bodyTo = lineNo;
    else fn = null;

    // قارئ بموضع: كلمة، فراغات، نص بين علامتي تنصيص
    let at = indent;
    const skip = () => { while (at < code.length && (code[at] === " " || code[at] === "\t")) at++; };
    const peekWord = () => ident.exec(code.slice(at))?.[0];
    const make = (name: string, kind: DefinitionKind, col: number): Definition =>
      ({ name, kind, line: lineNo, from: offset + col, to: offset + col + name.length });

    const addVariable = (name: string, col: number, kind: DefinitionKind) => {
      if (reserved(name)) return;
      if (fn) {
        if (fn.params.has(name) || fn.globals.has(name)) return;
        if (!fn.locals.has(name)) fn.locals.set(name, make(name, kind, col));
      } else if (!index.globals.has(name)) {
        index.globals.set(name, make(name, kind, col));
      }
    };

    /** «... والا خ:» في آخر السطر: «خ» يُعرَّف لكتلته. */
    const bindCatch = () => {
      if (!catchPattern) return;
      const m = catchPattern.exec(code);
      if (m) addVariable(m[2], m.index + m[0].lastIndexOf(m[2]), "binding");
    };

    let first = peekWord();
    if (!first) {
      bindCatch();
      continue;
    }

    // «خاص» قبل تعريف
    if (tables.modifierWords.has(first)) {
      const save = at;
      at += first.length;
      skip();
      const next = peekWord();
      if (next && (tables.definitionWords.has(next) || tables.constWords.has(next) || tables.externWords.has(next))) first = next;
      else at = save;
    }
    // خارجي ["مكتبة"] داله اسم(...)
    if (tables.externWords.has(first)) {
      at += first.length;
      skip();
      if (code.startsWith(quote, at)) {
        const close = code.indexOf(quote, at + 1);
        at = close < 0 ? code.length : close + 1;
        skip();
      }
      first = peekWord() ?? "";
    }

    const isDefinition = (tables.definitionWords.has(first) && /^[ \t]+/.test(code.slice(at + first.length)) &&
      ident.test(code.slice(at + first.length).trimStart())) ||
      (tables.errorSetWords.has(first) && /^[ \t]*[^=\s]/.test(code.slice(at + first.length)) && code.endsWith(":"));
    if (isDefinition) {
      at += first.length;
      skip();
      const name = peekWord();
      if (!name || tables.errorSetWords.has(first)) {
        bodyIndent = indent;
        body = { owner: "", kind: "errors" };
        continue;
      }
      const nameAt = at;
      at += name.length;
      const isFunction = !tables.structWords.has(first) && !tables.enumWords.has(first);
      const kind: DefinitionKind = isFunction ? "function" : tables.enumWords.has(first) ? "enum" : "struct";
      const def = make(name, kind, nameAt);
      if (!index.types.has(name)) index.types.set(name, def);
      if (!isFunction) {
        bodyIndent = indent;
        body = { owner: name, kind: kind === "enum" ? "enum" : "struct" };
        continue;
      }
      const scope: FunctionScope = {
        def, indent, bodyFrom: lineNo + 1, bodyTo: lineNo, params: new Map(), locals: new Map(), globals: new Set(),
      };
      // معاملات النوع [ن] ثم المعاملات (اسم نوع, ...)
      skip();
      for (const open of ["[", "("]) {
        if (code[at] !== open) continue;
        const close = matchingClose(code, at);
        if (close < 0) break;
        let partAt = at + 1;
        for (const part of code.slice(at + 1, close).split(",")) {
          const lead = part.length - part.trimStart().length;
          const word = ident.exec(part.trimStart())?.[0];
          if (word && splitTop(part).length === 1 && !scope.params.has(word)) {
            scope.params.set(word, make(word, "parameter", partAt + lead));
          }
          partAt += part.length + 1;
        }
        at = close + 1;
        skip();
      }
      // دالة خارجية بلا جسم: لا نطاق لها
      if (code.trimEnd().endsWith(":")) {
        index.functions.push(scope);
        fn = scope;
      }
      continue;
    }

    // استورد مكتبه [باسم م]   أو   استورد "ادوات/نصوص" [باسم ن]
    if (tables.importWords.has(first)) {
      at += first.length;
      skip();
      let spec: string;
      let specAt = at;
      if (code.startsWith(quote, at)) {
        const close = code.indexOf(quote, at + 1);
        if (close < 0) continue;
        spec = code.slice(at + 1, close);
        specAt = at + 1;
        at = close + 1;
      } else {
        spec = peekWord() ?? "";
        at += spec.length;
      }
      if (spec === "") continue;
      skip();
      const aliasWord = peekWord();
      let module = spec.slice(spec.lastIndexOf("/") + 1);
      if (extension && module.endsWith(extension)) module = module.slice(0, -extension.length);
      let moduleAt = specAt + spec.length - (spec.length - spec.lastIndexOf("/") - 1);
      if (aliasWord && tables.aliasWords.has(aliasWord)) {
        at += aliasWord.length;
        skip();
        const alias = peekWord();
        if (alias) {
          module = alias;
          moduleAt = at;
        }
      }
      index.imports.push({ module, spec, from: offset + moduleAt, to: offset + moduleAt + module.length });
      continue;
    }

    // عام أ، ب (داخل دالة: تصريح بأنها من مستوى الملف؛ وخارجها تعريف)
    if (tables.globalWords.has(first)) {
      const after = code.slice(at + first.length);
      if (after.trim() !== "" && !after.trim().startsWith("=")) {
        let partAt = at + first.length;
        for (const part of after.split(",")) {
          const lead = part.length - part.trimStart().length;
          const word = ident.exec(part.trimStart())?.[0];
          if (word) {
            if (fn) fn.globals.add(word);
            else addVariable(word, partAt + lead, "global");
          }
          partAt += part.length + 1;
        }
        continue;
      }
    }

    // لكل أ [، ب] في ...:
    if (tables.loopWords.has(first)) {
      at += first.length;
      const names: Array<[string, number]> = [];
      for (;;) {
        skip();
        const word = peekWord();
        if (!word || tables.loopSeparators.has(word)) break;
        names.push([word, at]);
        at += word.length;
        skip();
        if (code[at] !== ",") break;
        at++;
      }
      skip();
      const separator = peekWord();
      if (separator && tables.loopSeparators.has(separator)) for (const [w, col] of names) addVariable(w, col, "loop");
      bindCatch();
      continue;
    }

    // حاله شكل.دائرة(نق، ...):  يربط حمولة العضو
    if (caseWords.has(first)) {
      at += first.length;
      skip();
      const open = code.indexOf("(", at);
      const head = open < 0 ? "" : code.slice(at, open).trim();
      if (open > 0 && head !== "" && new RegExp(`^${tables.identChars}+(\\.${tables.identChars}+)?$`).test(head)) {
        const close = matchingClose(code, open);
        if (close > 0) {
          let partAt = open + 1;
          for (const part of code.slice(open + 1, close).split(",")) {
            const lead = part.length - part.trimStart().length;
            const word = part.trim();
            if (ident.exec(word)?.[0] === word) addVariable(word, partAt + lead, "binding");
            partAt += part.length + 1;
          }
        }
      }
      continue;
    }

    // [ثابت] اسم [نوع] = قيمة،  أو  اسم نوع،  أو  أ، ب = قيمة
    let kind: DefinitionKind = "variable";
    if (tables.constWords.has(first)) {
      kind = "constant";
      at += first.length;
      skip();
    } else {
      const kw = tables.keywords.get(first);
      if (kw && !kw.contextual) {
        bindCatch();
        continue;
      }
    }
    const statement = code.slice(at);
    const eq = assignmentAt(statement);
    if (eq >= 0) {
      const left = statement.slice(0, eq);
      const parts = left.split(",");
      if (parts.length > 1) {
        // إسناد متعدد: كل طرف اسم وحده
        let partAt = at;
        const names: Array<[string, number]> = [];
        for (const part of parts) {
          const lead = part.length - part.trimStart().length;
          const word = part.trim();
          if (ident.exec(word)?.[0] !== word) {
            names.length = 0;
            break;
          }
          names.push([word, partAt + lead]);
          partAt += part.length + 1;
        }
        for (const [w, col] of names) addVariable(w, col, kind);
      } else {
        const name = ident.exec(left)?.[0];
        if (name && isTypeTail(left.slice(name.length), tables)) addVariable(name, at, kind);
      }
    } else {
      // تصريح بلا قيمة: اسم نوع  (والنوع صف: اسم (أ نوع، ب نوع))
      const name = peekWord();
      const tail = name ? statement.slice(name.length) : "";
      if (name && tail.trim() !== "" && /^[ \t]/.test(tail) && isTypeTail(tail, tables)) addVariable(name, at, kind);
    }
    bindCatch();

  }
  return index;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** موضع «=» الإسناد في المستوى الأعلى (لا == ولا != ولا <= ولا += ولا داخل أقواس أو نص)، أو -1. */
function assignmentAt(s: string): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (ch === "=" && depth === 0) {
      if (s[i + 1] === "=" || "=!<>+-*/%&|^~:".includes(s[i - 1] ?? "")) return -1;
      return i;
    }
  }
  return -1;
}

/** ما بين الاسم و«=» نوعٌ مكتوب أو لا شيء (لا فهرسة ولا حقل ولا استدعاء). */
function isTypeTail(tail: string, tables: LanguageTables): boolean {
  const t = tail.trim();
  if (t === "") return true;
  if (t.startsWith("!")) return isTypeTail(t.slice(1), tables);
  if (t.startsWith("(")) {
    const body = t.endsWith("?") ? t.slice(0, -1) : t;
    const close = matchingClose(body, 0);
    if (close !== body.length - 1) return false;
    const parts = splitTop(body.slice(1, -1));
    return parts.length > 0 && tupleFields(body, tables).length === parts.length;
  }
  return new RegExp(`^${tables.identChars}+(\\.${tables.identChars}+)?(\\[.*\\])?\\??$`).test(t) && !tables.keywords.has(t);
}

/** الكلمة عند الموضع (أو قبله مباشرة) في النص، بحدودها. */
export function wordAt(text: string, pos: number, tables: LanguageTables): { word: string; from: number; to: number } | null {
  const identChar = new RegExp(tables.identChars);
  let from = pos;
  let to = pos;
  while (from > 0 && text[from - 1] !== "\n" && identChar.test(text[from - 1])) from--;
  while (to < text.length && text[to] !== "\n" && identChar.test(text[to])) to++;
  if (from === to) return null;
  const word = text.slice(from, to);
  if (/^[0-9٠-٩۰-۹]/.test(word)) return null;
  return { word, from, to };
}

/** هل الموضع في نص أو تعليق من سطره؟ (فحص سطري يكفي حين لا تتوفر شجرة المحرر.) */
function insideTextOrComment(lineText: string, column: number, tables: LanguageTables): boolean {
  return stripComment(lineText.slice(0, column), tables.info.comment).length < column || quoteOpen(lineText.slice(0, column));
}

function quoteOpen(s: string): boolean {
  let inString = false;
  for (let i = 0; i < s.length; i++) {
    if (inString && s[i] === "\\") i++;
    else if (s[i] === '"') inString = !inString;
  }
  return inString;
}

/** ما يدل عليه اسم في الملف. */
export type Resolution =
  /** تعريف في الملف نفسه. */
  | { kind: "here"; def: Definition }
  /** وحدة مستوردة (member: null)، أو عضو فيها بالاسم المؤهَّل  وحدة.عضو. */
  | { kind: "module"; module: string; spec: string; member: string | null }
  /** اسم بلا تعريف في الملف، والملف يستورد وحدات: قد يكون عضواً في إحداها (الاستيراد يتيح الاسم مباشرة). */
  | { kind: "imported"; name: string; imports: ImportRef[] };

/** المحلَّل عند الموضع: الكلمة بحدودها وما تدل عليه؛ null لما لا تعريف له (نص، تعليق، كلمة لغة، مدمج، مجهول). */
export function resolveAt(
  text: string, pos: number, tables: LanguageTables, index = indexDefinitions(text, tables), outline?: () => Outline,
): { word: string; from: number; to: number; resolution: Resolution } | null {
  const target = wordAt(text, pos, tables);
  if (!target) return null;
  const { word, from, to } = target;
  // في تعليق كتلة أو سطر «#!»: لا شيء (الأصل يُقرأ بعدها كما هو، فالمواضع نفسها)
  if (blankBlockComments(text, tables).slice(from, to) !== word) return null;
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = text.indexOf("\n", to);
  const lineText = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  if (insideTextOrComment(lineText, from - lineStart, tables)) return null;
  const found = (resolution: Resolution | null) => (resolution ? { word, from, to, resolution } : null);
  const here = (def: Definition | null | undefined) => found(def ? { kind: "here", def } : null);

  // حقل أو عضو في جسم هيكل أو تعداد، أو اسم في حمولة
  if (index.bodyWords.has(from)) return here(index.bodyWords.get(from));
  // اسم الوحدة في سطر الاستيراد
  const imported = index.imports.find((imp) => imp.from === from);
  if (imported) return found({ kind: "module", module: imported.module, spec: imported.spec, member: null });

  const before = text.slice(lineStart, from);
  if (before.trimEnd().endsWith(".")) {
    // بعد نقطة: عضو وحدة، أو عضو تعداد، أو حقل في هيكل
    const expr = expressionBefore(before.trimEnd().slice(0, -1), tables);
    const plain = new RegExp(`^${tables.identChars}+$`).test(expr);
    if (plain) {
      const local = scopeLookup(index, expr, lineNumberAt(text, from));
      const module = index.imports.find((imp) => imp.module === expr);
      if (module && !local) return found({ kind: "module", module: module.module, spec: module.spec, member: word });
      if (local?.kind === "enum") return here(index.members.get(expr)?.get(word));
    }
    const o = outline ? outline() : buildOutline(text, tables);
    const struct = structOf(typeOfExpression(expr, o, tables), o);
    const field = struct ? index.members.get(struct.name)?.get(word) : undefined;
    if (field) return here(field);
    // الاستدعاء الموحَّد (منذ 0.12):  ا.بعد2(ب)  هو  بعد2(ا, ب)؛ والحقل بالاسم نفسه يغلبه (أعلاه)
    const called = text.slice(to, lineEnd < 0 ? text.length : lineEnd).trimStart().startsWith("(");
    const fn = called ? scopeLookup(index, word, lineNumberAt(text, from)) : null;
    return here(fn?.kind === "function" ? fn : null);
  }
  // وسيط مسمّى في استدعاء:  نقطة(س=1)  ← حقل الهيكل إن كان المستدعى هيكلاً معرَّفاً هنا
  const after = text.slice(to, lineEnd < 0 ? text.length : lineEnd).trimStart();
  if (/^=(?!=)/.test(after) && depthAt(lineText, from - lineStart) > 0) {
    const callee = calleeAt(lineText, from - lineStart, tables);
    return here(callee && index.types.get(callee)?.kind === "struct" ? index.members.get(callee)?.get(word) : null);
  }
  const kw = tables.keywords.get(word);
  if (kw && !kw.contextual) return null;

  const local = scopeLookup(index, word, lineNumberAt(text, from));
  if (local) return here(local);
  // اسم وحدة مستوردة في الكود (مكتبه.مربع): الوحدة نفسها
  const asModule = index.imports.find((imp) => imp.module === word);
  if (asModule) return found({ kind: "module", module: asModule.module, spec: asModule.spec, member: null });
  if (tables.builtins.has(word) || tables.constants.has(word) || tables.types.has(word)) return null;
  return index.imports.length ? found({ kind: "imported", name: word, imports: index.imports }) : null;
}

const lineNumberAt = (text: string, pos: number) => {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < pos; i = text.indexOf("\n", i + 1)) n++;
  return n;
};

/** الاسم في نطاق السطر: معامل الدالة أو محليها، ثم الدوال والهياكل والتعدادات، ثم متغيرات الملف. */
function scopeLookup(index: DefinitionIndex, name: string, lineNo: number): Definition | null {
  const fn = index.functions.find((f) => lineNo >= f.def.line && lineNo <= f.bodyTo);
  if (fn) {
    const own = fn.params.get(name) ?? (fn.globals.has(name) ? undefined : fn.locals.get(name));
    if (own) return own;
  }
  return index.types.get(name) ?? index.globals.get(name) ?? null;
}

/** تعريف الاسم الذي عند الموضع، في الملف نفسه؛ null إن لم يكن له تعريف هنا. */
export function definitionAt(text: string, pos: number, tables: LanguageTables, index = indexDefinitions(text, tables)): Definition | null {
  const r = resolveAt(text, pos, tables, index);
  return r?.resolution.kind === "here" ? r.resolution.def : null;
}

/** تعريف من مستوى الملف باسمه (لفتح ملف وحدة عند عضو فيها): دالة أو هيكل أو تعداد أو ثابت/متغير. */
export function topLevelDefinition(text: string, name: string, tables: LanguageTables): Definition | null {
  const index = indexDefinitions(text, tables);
  return index.types.get(name) ?? index.globals.get(name) ?? null;
}

function depthAt(line: string, column: number): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < column; i++) {
    const ch = line[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
  }
  return depth;
}

/** اسم المستدعى للقوس المفتوح الذي يحيط بالعمود (نقطة في  نقطة(س=1)). */
function calleeAt(line: string, column: number, tables: LanguageTables): string | null {
  let depth = 0;
  for (let i = column - 1; i >= 0; i--) {
    const ch = line[i];
    if (")]}".includes(ch)) depth++;
    else if ("([{".includes(ch)) {
      if (depth === 0) {
        if (ch !== "(") return null;
        // هيكل معمَّم:  زوج[نص, كسر](أ=...)  ← زوج؛ وهيكل من وحدة (وحدة.هيكل) ليس هيكلاً في الملف
        let head = line.slice(0, i).trimEnd();
        if (head.endsWith("]")) {
          let d = 0;
          let j = head.length - 1;
          for (; j >= 0; j--) {
            if (head[j] === "]") d++;
            else if (head[j] === "[" && --d === 0) break;
          }
          head = head.slice(0, Math.max(j, 0)).trimEnd();
        }
        const m = new RegExp(`(${tables.identChars}+)$`).exec(head);
        if (!m || head.slice(0, m.index).trimEnd().endsWith(".")) return null;
        return m[1];
      }
      depth--;
    }
  }
  return null;
}

/** كل موضع في الملف يدل على التعريف نفسه (ومنه التعريف). */
export function referencesOf(text: string, def: Definition, tables: LanguageTables, index = indexDefinitions(text, tables)): Array<{ from: number; to: number }> {
  let cached: Outline | null = null;
  const outline = () => (cached ??= buildOutline(text, tables));
  return occurrences(text, def.name, tables).filter(({ from }) => {
    const r = resolveAt(text, from, tables, index, outline);
    return r?.resolution.kind === "here" && r.resolution.def.from === def.from;
  });
}

/** مواضع الاسم كلمةً كاملة في النص (خارج النصوص والتعليقات يحكم بها resolveAt). */
function occurrences(text: string, name: string, tables: LanguageTables): Array<{ from: number; to: number }> {
  const identChar = new RegExp(tables.identChars);
  const out: Array<{ from: number; to: number }> = [];
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (at > 0 && identChar.test(text[at - 1])) continue;
    if (at + name.length < text.length && identChar.test(text[at + name.length])) continue;
    out.push({ from: at, to: at + name.length });
  }
  return out;
}

/** الموضع في كود (لا نص ولا تعليق) وليس بعد نقطة. */
function inCode(text: string, from: number, tables: LanguageTables): boolean {
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = text.indexOf("\n", from);
  const lineText = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  return !insideTextOrComment(lineText, from - lineStart, tables) && !text.slice(lineStart, from).trimEnd().endsWith(".");
}

export type RenameTarget = { ok: true; def: Definition; word: string } | { ok: false; reason: string };

/** ما يُعاد تسميته عند الموضع: تعريف في الملف نفسه، لا حقل ولا عضو تعداد ولا ما في وحدة أخرى. */
export function renameTargetAt(text: string, pos: number, tables: LanguageTables, index = indexDefinitions(text, tables)): RenameTarget {
  const r = resolveAt(text, pos, tables, index);
  if (!r) return { ok: false, reason: "No symbol defined in this file at the cursor." };
  const { resolution } = r;
  if (resolution.kind !== "here") return { ok: false, reason: `"${r.word}" is defined in another module; renaming works inside this file only.` };
  if (resolution.def.kind === "member") {
    return { ok: false, reason: `"${r.word}" is an enum member; renaming enum members is not supported yet.` };
  }
  return { ok: true, def: resolution.def, word: r.word };
}

export type RenameResult =
  | { ok: true; changes: Array<{ from: number; to: number; insert: string }> }
  | { ok: false; reason: string };

/** تغييرات إعادة تسمية الرمز عند الموضع إلى newName في الملف كله، أو سبب الرفض. لا يُمسّ نص ولا تعليق. */
export function renameAt(text: string, pos: number, newName: string, tables: LanguageTables): RenameResult {
  const index = indexDefinitions(text, tables);
  const target = renameTargetAt(text, pos, tables, index);
  if (!target.ok) return target;
  const name = newName.trim();
  if (name === target.word) return { ok: true, changes: [] };
  if (!new RegExp(`^${tables.identChars}+$`).test(name) || /^[0-9٠-٩۰-۹]/.test(name)) {
    return { ok: false, reason: `"${name}" is not a valid name.` };
  }
  if (tables.keywords.has(name) || tables.builtins.has(name) || tables.constants.has(name) || tables.types.has(name)) {
    return { ok: false, reason: `"${name}" is a keyword or a built-in name of the language.` };
  }
  if (target.def.kind === "field") return renameField(text, target.def, name, tables, index);
  // الاسم الجديد مستعمل في الملف (تعريفاً أو استعمالاً أو وحدةً مستوردة): الإعادة قد تغيّر معنى الكود
  const taken = index.types.has(name) || index.globals.has(name) || index.imports.some((imp) => imp.module === name) ||
    index.functions.some((f) => f.params.has(name) || f.locals.has(name)) ||
    occurrences(text, name, tables).some(({ from }) => inCode(text, from, tables));
  if (taken) return { ok: false, reason: `The name "${name}" is already used in this file.` };
  const changes = referencesOf(text, target.def, tables, index).map((r) => ({ ...r, insert: name }));
  return { ok: true, changes };
}

/**
 * إعادة تسمية حقل: في جسم هيكله، وبعد كل نقطة يُعرف أن ما قبلها من هذا الهيكل، وفي الوسائط المسمّاة لإنشائه
 * (نقطة(س=1)). وبعد نقطة لا يُعرف نوع ما قبلها لا يُخمَّن: تُرفض الإعادة ويُذكر السطر، كي لا يبقى استعمال قديم.
 */
function renameField(text: string, def: Definition, name: string, tables: LanguageTables, index: DefinitionIndex): RenameResult {
  const owner = [...index.members].find(([, fields]) => [...fields.values()].some((f) => f.from === def.from))?.[0];
  if (!owner) return { ok: false, reason: `Could not find the struct of the field "${def.name}".` };
  if (index.members.get(owner)!.has(name)) return { ok: false, reason: `The struct "${owner}" already has a field named "${name}".` };
  // ما بعد النقطة بالاسم الجديد موجود في الكود (حقل آخر، أو دالة تُستدعى استدعاءً موحَّداً): قد يتغير معناه
  const after = occurrences(text, name, tables).filter(({ from }) => inCodeAfterDot(text, from, tables));
  if (after.length || index.types.get(name)?.kind === "function") {
    return { ok: false, reason: `The name "${name}" is used after a dot or names a function in this file; the meaning of the code could change.` };
  }
  let cached: Outline | null = null;
  const outline = () => (cached ??= buildOutline(text, tables));
  const changes: Array<{ from: number; to: number; insert: string }> = [];
  for (const { from, to } of occurrences(text, def.name, tables)) {
    const r = resolveAt(text, from, tables, index, outline);
    if (r?.resolution.kind === "here" && r.resolution.def.from === def.from) changes.push({ from, to, insert: name });
    else if (!r && inCodeAfterDot(text, from, tables)) {
      return { ok: false, reason: `The type before ".${def.name}" on line ${lineNumberAt(text, from)} is not known; nothing was changed.` };
    }
  }
  return { ok: true, changes };
}

/** الموضع في كود (لا نص ولا تعليق) وبعد نقطة. */
function inCodeAfterDot(text: string, from: number, tables: LanguageTables): boolean {
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = text.indexOf("\n", from);
  const lineText = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  return !insideTextOrComment(lineText, from - lineStart, tables) && text.slice(lineStart, from).trimEnd().endsWith(".");
}
