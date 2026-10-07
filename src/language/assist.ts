// الإكمال التلقائي وتلميحات الدوال: كلمات اللغة من وصف المجمّع + الأسماء المعرّفة في الملف.
import { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Extension, StateField } from "@codemirror/state";
import { EditorView, Tooltip, hoverTooltip, showTooltip } from "@codemirror/view";
import { BuiltinInfo, LanguageTables } from "./info";

const SKIP_NODES = new Set(["langString", "langEscape", "langCharacter", "langComment"]);

function insideTextOrComment(state: EditorState, pos: number): boolean {
  return SKIP_NODES.has(syntaxTree(state).resolveInner(pos, -1).name);
}

/** الأسماء المعرّفة في الملف: دوال (مع معاملاتها)، هياكل، متغيرات، ثوابت، متغيرات حلقات. */
export function documentSymbols(text: string, tables: LanguageTables): Completion[] {
  const id = `${tables.identChars}+`;
  const found = new Map<string, Completion>();
  const add = (label: string, type: string, detail: string) => {
    if (!found.has(label) && !tables.keywords.has(label) && !tables.constants.has(label)) {
      found.set(label, { label, type, detail, boost: 1 });
    }
  };
  const funcDef = new RegExp(`^[ \\t]*داله[ \\t]+(${id})[ \\t]*\\(([^)]*)\\)[ \\t]*(${id})?`);
  const structDef = new RegExp(`^[ \\t]*هيكل[ \\t]+(${id})`);
  const assign = new RegExp(`^[ \\t]*(ثابت[ \\t]+)?(${id})(?:[ \\t]+(${id}))?[ \\t]*=(?!=)`);
  const loopVar = new RegExp(`^[ \\t]*لكل[ \\t]+(${id})[ \\t]+في`);
  const globalDecl = new RegExp(`^[ \\t]*عام[ \\t]+(${id}(?:[ \\t]*,[ \\t]*${id})*)[ \\t]*$`);

  for (const line of text.split("\n")) {
    let m: RegExpExecArray | null;
    if ((m = funcDef.exec(line))) {
      add(m[1], "function", `داله (${m[2].trim()})${m[3] ? " " + m[3] : ""}`);
      for (const param of m[2].split(",")) {
        const [name, type] = param.trim().split(/[ \t]+/);
        if (name) add(name, "variable", type ? `معامل ${type}` : "معامل");
      }
    } else if ((m = structDef.exec(line))) {
      add(m[1], "class", "هيكل");
    } else if ((m = loopVar.exec(line))) {
      add(m[1], "variable", "متغير حلقة");
    } else if ((m = assign.exec(line))) {
      add(m[2], m[1] ? "constant" : "variable", m[1] ? "ثابت" : m[3] ? `متغير ${m[3]}` : "متغير");
    } else if ((m = globalDecl.exec(line))) {
      for (const name of m[1].split(",")) add(name.trim(), "variable", "متغير عام");
    }
  }
  return [...found.values()];
}

function languageCompletions(tables: LanguageTables): Completion[] {
  const { info } = tables;
  const out: Completion[] = [];
  for (const kw of info.keywords) {
    if (kw.word === "_") continue;
    out.push({ label: kw.word, type: "keyword", detail: "كلمة مفتاحية", info: kw.description });
  }
  for (const c of info.compound_keywords) {
    out.push({ label: c.words, type: "keyword", detail: "كلمة مفتاحية", info: c.description });
  }
  for (const t of info.types) out.push({ label: t.word, type: "type", detail: "نوع", info: t.description });
  for (const c of info.constants) out.push({ label: c.word, type: "constant", detail: c.type, info: c.description });
  for (const b of info.builtins) {
    out.push({
      label: b.name,
      type: "function",
      detail: b.returns ? `← ${b.returns}` : "أمر",
      info: `${b.summary}\n${b.usage}`,
      apply: b.name + "(",
    });
  }
  return out;
}

export function completionSource(tables: LanguageTables) {
  const word = new RegExp(`${tables.identChars}*$`);
  const validFor = new RegExp(`^${tables.identChars}*$`);
  const staticOptions = languageCompletions(tables);

  return (context: CompletionContext): CompletionResult | null => {
    const before = context.matchBefore(word);
    if (!before || (before.from === before.to && !context.explicit)) return null;
    if (/^[0-9\u0660-\u0669]/.test(before.text)) return null;            // عدد لا اسم
    if (insideTextOrComment(context.state, context.pos)) return null;
    const typed = before.text;
    const symbols = documentSymbols(context.state.doc.toString(), tables)
      // الاسم الذي يُكتب الآن لأول مرة ليس اقتراحاً
      .filter((s) => s.label !== typed || countOccurrences(context.state.doc.toString(), typed) > 1);
    const taken = new Set(symbols.map((s) => s.label));
    return {
      from: before.from,
      options: [...symbols, ...staticOptions.filter((o) => !taken.has(o.label))],
      validFor,
    };
  };
}

function countOccurrences(text: string, word: string): number {
  if (!word) return 0;
  let count = 0;
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + word.length)) count++;
  return count;
}

function tooltipDom(title: string, lines: string[]): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "lang-tooltip";
  dom.dir = "rtl";
  const head = document.createElement("div");
  head.className = "lang-tooltip-title";
  head.textContent = title;
  dom.appendChild(head);
  for (const line of lines) {
    const row = document.createElement("div");
    row.textContent = line;
    dom.appendChild(row);
  }
  return dom;
}

function builtinLines(b: BuiltinInfo): string[] {
  const lines = [b.summary];
  if (b.returns) lines.push(`يُرجع: ${b.returns}`);
  if (b.aliases.length) lines.push(`يُكتب أيضاً: ${b.aliases.join("، ")}`);
  return lines;
}

/** الدالة المدمجة التي يقع المؤشر داخل قوسي استدعائها (في السطر نفسه)، إن وُجدت. */
export function enclosingBuiltinCall(state: EditorState, pos: number, tables: LanguageTables) {
  const line = state.doc.lineAt(pos);
  const text = line.text.slice(0, pos - line.from);
  let inString = false;
  // نمسح للأمام لمعرفة النصوص، ونحتفظ بمواضع الأقواس المفتوحة
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === tables.info.comment) return null;
    else if (ch === "(") open.push(i);
    else if (ch === ")") open.pop();
  }
  if (inString) return null;
  const identEnd = new RegExp(`(${tables.identChars}+)[ \\t]*$`);
  for (let k = open.length - 1; k >= 0; k--) {
    const name = identEnd.exec(text.slice(0, open[k]));
    const builtin = name && tables.builtins.get(name[1]);
    if (builtin) return { builtin, at: line.from + open[k] };
  }
  return null;
}

export function assistance(tables: LanguageTables): Extension {
  const identChar = new RegExp(tables.identChars);

  const hover = hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    let from = pos - line.from;
    let to = from;
    while (from > 0 && identChar.test(line.text[from - 1])) from--;
    while (to < line.text.length && identChar.test(line.text[to])) to++;
    if (from === to || insideTextOrComment(view.state, pos)) return null;
    const text = line.text.slice(from, to);

    let dom: HTMLElement | null = null;
    const builtin = tables.builtins.get(text);
    const kw = tables.keywords.get(text);
    if (builtin) dom = tooltipDom(builtin.usage, builtinLines(builtin));
    else if (tables.constants.has(text)) dom = tooltipDom(text, [tables.constants.get(text)!]);
    else if (kw) dom = tooltipDom(text, [kw.description]);
    else if (tables.types.has(text)) dom = tooltipDom(`النوع ${text}`, [tables.types.get(text)!]);
    if (!dom) return null;
    const content = dom;
    return { pos: line.from + from, end: line.from + to, above: true, create: () => ({ dom: content }) };
  });

  // تلميح الصيغة أثناء كتابة وسائط دالة مدمجة
  const signature = StateField.define<Tooltip | null>({
    create: () => null,
    update(value, tr) {
      if (!tr.docChanged && !tr.selection) return value;
      const range = tr.state.selection.main;
      if (!range.empty) return null;
      const call = enclosingBuiltinCall(tr.state, range.head, tables);
      if (!call) return null;
      return {
        pos: call.at,
        above: true,
        strictSide: true,
        arrow: false,
        create: () => ({ dom: tooltipDom(call.builtin.usage, [call.builtin.summary]) }),
      };
    },
    provide: (field) => showTooltip.from(field),
  });

  return [hover, signature, EditorView.baseTheme({
    ".lang-tooltip": { padding: "4px 10px", fontSize: "13px", maxWidth: "460px", lineHeight: "1.7" },
    ".lang-tooltip-title": { color: "#ffeb3b", fontWeight: "bold", direction: "rtl" },
  })];
}
