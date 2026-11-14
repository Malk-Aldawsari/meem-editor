// الانتقال إلى التعريف داخل الملف: الدوال والهياكل والتعدادات والمتغيرات (والمعاملات، ومتغيرات الحلقات، وما يربطه
// «والا خ:» و«حاله شكل.دائرة(نق):»). استنباط سطري كالمخطط (outline.ts)، لكن بمواضع، وبنطاقين: جسم الدالة، والملف.
// كلمات اللغة كلها من جداول المجمّع (LanguageTables)؛ لا كلمة مكتوبة هنا.
//
// الحل كما في اللغة: داخل دالة، الاسم معاملٌ لها، أو متغير محلي (أول إسناد له في جسمها، ما لم يُصرَّح به «عام»)، وإلا
// فهو من مستوى الملف: دالة أو هيكل أو تعداد، ثم متغير عام (أول إسناد له خارج الدوال). الاسم بعد نقطة (حقل، عضو تعداد،
// عضو وحدة) لا يُحل هنا، ولا ما في نص أو تعليق، ولا كلمات اللغة ودوالها المدمجة.
import { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { LanguageTables } from "./info";
import { matchingClose, splitTop, stripComment, tupleFields } from "./outline";

export type DefinitionKind =
  | "function" | "struct" | "enum" | "variable" | "constant" | "parameter" | "loop" | "global" | "binding";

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
}

const roleWords = (tables: LanguageTables, role: string) =>
  new Set([...tables.keywords.values()].filter((k) => k.role === role).flatMap((k) => [k.word, ...k.aliases]));

export function indexDefinitions(text: string, tables: LanguageTables): DefinitionIndex {
  const ident = new RegExp(`^${tables.identChars}+`);
  const comment = tables.info.comment;
  const quote = tables.info.string.quote;
  const caseWords = roleWords(tables, "case");
  const catchWords = roleWords(tables, "catch");
  const index: DefinitionIndex = { types: new Map(), globals: new Map(), functions: [] };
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
  let offset = 0;
  const lines = text.split("\n");

  for (let n = 0; n < lines.length; offset += lines[n].length + 1, n++) {
    const raw = lines[n];
    const code = stripComment(raw, comment).trimEnd();
    if (code.trim() === "") continue;
    const lineNo = n + 1;
    const indent = code.length - code.trimStart().length;

    if (bodyIndent >= 0 && indent > bodyIndent) continue;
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

    if (tables.importWords.has(first)) continue;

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
    const body = t.endsWith("؟") ? t.slice(0, -1) : t;
    const close = matchingClose(body, 0);
    if (close !== body.length - 1) return false;
    const parts = splitTop(body.slice(1, -1));
    return parts.length > 0 && tupleFields(body, tables).length === parts.length;
  }
  return new RegExp(`^${tables.identChars}+(\\.${tables.identChars}+)?(\\[.*\\])?؟?$`).test(t) && !tables.keywords.has(t);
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

/** تعريف الاسم الذي عند الموضع، في الملف نفسه؛ null إن لم يكن له تعريف هنا. */
export function definitionAt(text: string, pos: number, tables: LanguageTables, index = indexDefinitions(text, tables)): Definition | null {
  const target = wordAt(text, pos, tables);
  if (!target) return null;
  const { word, from, to } = target;
  const lineStart = text.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = text.indexOf("\n", to);
  const lineText = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
  if (insideTextOrComment(lineText, from - lineStart, tables)) return null;
  // بعد نقطة: حقل أو عضو تعداد أو عضو وحدة
  if (text.slice(lineStart, from).trimEnd().endsWith(".")) return null;
  // اسم وسيط مسمّى داخل استدعاء:  نقطة(س=1)
  const after = text.slice(to, lineEnd < 0 ? text.length : lineEnd).trimStart();
  if (/^=(?!=)/.test(after) && depthAt(lineText, from - lineStart) > 0) return null;
  const kw = tables.keywords.get(word);
  if (kw && !kw.contextual) return null;

  const lineNo = text.slice(0, from).split("\n").length;
  const fn = index.functions.find((f) => lineNo >= f.def.line && lineNo <= f.bodyTo);
  if (fn) {
    const own = fn.params.get(word) ?? (fn.globals.has(word) ? undefined : fn.locals.get(word));
    if (own) return own;
  }
  return index.types.get(word) ?? index.globals.get(word) ?? null;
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

/** ينقل المؤشر إلى تعريف الاسم الذي عند pos ويحدّده؛ false إن لم يكن له تعريف في الملف. */
export function jumpToDefinition(view: EditorView, pos: number, tables: LanguageTables): boolean {
  const def = definitionAt(view.state.doc.toString(), pos, tables);
  if (!def) return false;
  view.dispatch({
    selection: { anchor: def.from, head: def.to },
    effects: EditorView.scrollIntoView(def.from, { y: "center" }),
    userEvent: "select.definition",
  });
  view.focus();
  return true;
}

/** F12 على اسم، أو Ctrl+نقر عليه: الانتقال إلى تعريفه في الملف نفسه. */
export function definitionNavigation(tables: LanguageTables): Extension {
  return [
    keymap.of([{ key: "F12", run: (view) => jumpToDefinition(view, view.state.selection.main.head, tables), preventDefault: true }]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null || !jumpToDefinition(view, pos, tables)) return false;
        event.preventDefault();
        return true;
      },
    }),
  ];
}
