// الإكمال التلقائي وتلميحات الدوال: كلمات اللغة من وصف المجمّع + الأسماء المعرّفة في الملف.
import { Completion, CompletionContext, CompletionResult, snippetCompletion } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Extension, StateField } from "@codemirror/state";
import { EditorView, Tooltip, hoverTooltip, showTooltip } from "@codemirror/view";
import { BuiltinInfo, LanguageTables, commonTypes } from "./info";
import { Outline, buildOutline, expressionBefore, structOf, tupleFields, typeOfExpression } from "./outline";

const SKIP_NODES = new Set(["langString", "langEscape", "langCharacter", "langComment"]);

function insideTextOrComment(state: EditorState, pos: number): boolean {
  return SKIP_NODES.has(syntaxTree(state).resolveInner(pos, -1).name);
}

/** الأسماء المعرّفة في الملف: دوال (مع معاملاتها)، هياكل، متغيرات، ثوابت، متغيرات حلقات. */
export function documentSymbols(text: string, tables: LanguageTables, outline = buildOutline(text, tables)): Completion[] {
  const found = new Map<string, Completion>();
  const add = (label: string, type: string, detail: string) => {
    const kw = tables.keywords.get(label);
    if (!found.has(label) && !(kw && !kw.contextual) && !tables.constants.has(label)) {
      found.set(label, { label, type, detail, boost: 1 });
    }
  };
  const signature = (list: { name: string; type: string | null }[]) =>
    list.map((p) => (p.type ? `${p.name} ${p.type}` : p.name)).join(", ");
  for (const f of outline.functions.values()) {
    add(f.name, "function", `func (${signature(f.params)})${f.returns ? " " + f.returns : ""}`);
  }
  for (const s of outline.structs.values()) add(s.name, "class", `struct (${signature(s.fields)})`);
  const KIND: Record<string, [string, string]> = {
    variable: ["variable", "variable"], constant: ["constant", "constant"], parameter: ["variable", "parameter"],
    loop: ["variable", "loop variable"], global: ["variable", "global variable"],
  };
  for (const v of outline.variables.values()) {
    const [type, label] = KIND[v.kind];
    add(v.name, type, v.type ? `${label} ${v.type}` : label);
  }
  return [...found.values()];
}

function languageCompletions(tables: LanguageTables): Completion[] {
  const { info } = tables;
  const out: Completion[] = [];
  for (const kw of info.keywords) {
    if (kw.word === "_") continue;
    out.push({ label: kw.word, type: "keyword", detail: "keyword", info: kw.description });
  }
  for (const c of info.compound_keywords) {
    out.push({ label: c.words, type: "keyword", detail: "keyword", info: c.description });
  }
  out.push(...typeCompletions(tables));
  for (const c of info.constants) out.push({ label: c.word, type: "constant", detail: c.type, info: c.description });
  for (const b of info.builtins) {
    out.push({
      label: b.name,
      type: "function",
      detail: b.returns ? `→ ${b.returns}` : "command",
      info: `${b.summary}\n${b.usage}`,
      apply: b.name + "(",
    });
  }
  return out;
}

/** أنواع اللغة كما يصفها المجمّع؛ النوع الذي له صيغة بوسائط (قائمة[...]) تُعرض صيغته. */
function typeCompletions(tables: LanguageTables): Completion[] {
  return tables.info.types.map((t) => {
    const form = tables.typeForms.get(t.word);
    return { label: t.word, type: "type", detail: form ?? "type", info: t.description || undefined };
  });
}

/**
 * القوالب: كل قالب يذكر كلمات اللغة التي يستعملها، ولا يُعرض إلا إن وصفها المجمّع الحالي كلها
 * (فلا يقترح المحرر صيغة لا يعرفها المجمّع). #{اسم} موضع يُتنقّل إليه بـ Tab، و \t مستوى إزاحة.
 * {INT} و{FLOAT} اسما نوعي العدد والكسر كما يصفهما المجمّع (i64 وf64: commonTypes).
 */
const SNIPPETS: { label: string; title: string; words: string[]; template: string }[] = [
  { label: "struct", title: "A struct with a field", words: ["struct", "{INT}"], template: "struct #{Name}:\n\t#{field} #{{INT}}" },
  {
    label: "func", title: "A function", words: ["func", "{INT}", "void"],
    template: "func #{name}(#{param} #{{INT}}) #{void}:\n\t#{}",
  },
  {
    label: "pointer", title: "A pointer to a new slot", words: ["pointer", "{INT}", "new"],
    template: "#{p} pointer[#{{INT}}] = new(#{0})",
  },
  { label: "for", title: "A loop over a range", words: ["for", "in", "range"], template: "for #{i} in range(#{10}):\n\t#{}" },
  { label: "while", title: "A conditional loop", words: ["while"], template: "while #{condition}:\n\t#{}" },
  {
    label: "match", title: "Match a value", words: ["match", "case", "_"],
    template: "match #{value}:\n\tcase #{1}:\n\t\t#{}\n\tcase _:\n\t\t#{}",
  },
  {
    label: "extern", title: "Declare a function from a C library", words: ["extern", "func", "{FLOAT}", "as"],
    template: 'extern "#{m}" func #{c_sqrt}(#{x} #{{FLOAT}}) #{{FLOAT}} as "#{sqrt}"',
  },
  { label: "if", title: "A condition with an else branch", words: ["if", "else"], template: "if #{condition}:\n\t#{}\nelse:\n\t#{}" },
  {
    label: "enum", title: "An enum: one member per line, used as Name.member", words: ["enum"],
    template: "enum #{Color}:\n\t#{red}\n\t#{green}",
  },
  { label: "errors", title: "The program's errors, beyond the standard set", words: ["errors"], template: "errors:\n\t#{Invalid}" },
  {
    label: "func !", title: "A function that can fail: ! before the return type, and return error.Name on failure",
    words: ["func", "if", "return", "error", "{INT}"],
    template: "func #{half}(#{n} #{{INT}}) !#{{INT}}:\n\tif #{n < 0}:\n\t\treturn error.#{OutOfRange}\n\treturn #{n / 2}",
  },
  {
    label: "iferr", title: "Handle the error of a !T expression: each error its own way; the last line of each branch is the fallback value",
    words: ["iferr", "match", "case", "_", "error", "parse", "{INT}"],
    template:
      '#{result} = parse(#{"42"}, #{{INT}}) iferr e:\n\tmatch e:\n\t\tcase error.#{InvalidFormat}:\n\t\t\t#{0}\n\t\tcase _:\n\t\t\t#{-1}',
  },
  {
    label: "danger", title: "A low-level block: raw memory with no bounds checks (refused by --no-unsafe)",
    words: ["danger", "alloc_raw", "free", "i32"],
    template: "danger:\n\t#{p} = alloc_raw(#{i32}, #{4})\n\t#{p}[0] = #{1}\n\tfree(#{p})",
  },
  {
    label: "sort_by", title: "Sort a list in place with a comparator: before(a, b) is true when a comes before b",
    words: ["func", "bool", "return", "sort_by", "{INT}", "list"],
    template: "func #{before}(#{a} #{{INT}}, #{b} #{{INT}}) bool:\n\treturn #{a < b}\n#{numbers} list[#{{INT}}] = [#{3, 1, 2}]\nsort_by(#{numbers}, #{before})",
  },
  {
    label: "arena", title: "An arena allocator, reset all at once when the block ends (closure)",
    words: ["arena", "default", "closure", "reset"],
    template: "#{scratch} = arena(default)\nclosure reset(#{scratch})",
  },
];

/** القوالب بأسماء هذا المجمّع: {INT} {FLOAT} محلولة، وما لا يُعرف له اسم يُسقط القالب. */
export function resolvedSnippets(tables: LanguageTables): { label: string; title: string; words: string[]; template: string }[] {
  const { int, float } = commonTypes(tables);
  const names: Record<string, string | null> = { "{INT}": int, "{FLOAT}": float };
  const out = [];
  for (const s of SNIPPETS) {
    const words = s.words.map((w) => (w in names ? names[w] : w));
    if (words.some((w) => w === null)) continue;
    const template = s.template.split("{INT}").join(int ?? "").split("{FLOAT}").join(float ?? "");
    out.push({ ...s, words: words as string[], template });
  }
  return out;
}

export function snippetCompletions(tables: LanguageTables): Completion[] {
  const known = (w: string) =>
    tables.keywords.has(w) || tables.types.has(w) || tables.builtins.has(w) || tables.constants.has(w) ||
    tables.compounds.some((c) => c.words === w);
  return resolvedSnippets(tables).filter((s) => s.words.every(known)).map((s) =>
    snippetCompletion(s.template, {
      label: s.label, type: "text", detail: "template", boost: -1,
      info: `${s.title}\n${s.template.replace(/#\{([^}]*)\}/g, "$1").replace(/\t/g, "    ")}`,
    }),
  );
}

export type CompletionPlace = "type" | "member" | "statement" | "import" | "general";

/** وصف وحدة كما يطبعه المجمّع:  --list-module اسم --json  (العلني فقط). */
export interface ModuleInfo {
  module: string;
  file: string;
  standard: boolean;
  functions: { name: string; usage: string; params: { name: string; type: string | null }[]; returns: string | null; summary: string; doc: string[]; line: number }[];
  structs: { name: string; fields: { name: string; type: string | null; has_default: boolean }[]; summary: string; doc: string[]; line: number }[];
  constants: { name: string; type: string | null; summary: string; doc: string[]; line: number }[];
}

/** وحدة يجدها «استورد اسم» (من --list-modules --json). */
export interface ModuleCandidate {
  name: string;
  /** standard القياسية، local مجلد الملف، project مكتبات/، path من MEEM_PATH. */
  origin: string;
  path: string;
  /** الاسم نفسه ظهر في مستوى أسبق، فهذا الملف لا يصل إليه «استورد اسم». */
  shadowed: boolean;
}

/** ما يسأل عنه الإكمالُ المجمّعَ (عبر الخلفية): وصف وحدة مستوردة، والوحدات المتاحة للاستيراد. */
export interface ModuleServices {
  /** spec كما كُتب بعد كلمة الاستيراد بلا تنصيص؛ null إن لم يجدها المجمّع. */
  moduleInfo: (spec: string) => Promise<ModuleInfo | null>;
  availableModules: () => Promise<ModuleCandidate[]>;
  /** الانتقال إلى تعريف في ملف وحدة مستوردة (F12 وCtrl+نقر): file مسار كامل كما يصفه المجمّع، وmember اسم العضو
   *  (null: الوحدة نفسها)، وline سطره إن ذكره المجمّع. */
  openDefinition?: (target: { file: string; standard: boolean; member: string | null; line: number | null }) => void;
}

const docText = (summary: string, doc: string[], fallback: string) => [summary, ...doc.filter((d) => d !== summary)].join("\n").trim() || fallback;

/** أعضاء الوحدة كاقتراحات؛ onlyTypes في موضع النوع (وحدة.هيكل). */
export function moduleMembers(info: ModuleInfo, onlyTypes: boolean): Completion[] {
  const from = `from the module ${info.module}`;
  const structs: Completion[] = info.structs.map((s) => ({
    label: s.name, type: "class",
    detail: `struct (${s.fields.map((f) => (f.type ? `${f.name} ${f.type}` : f.name)).join(", ")})`,
    info: docText(s.summary, s.doc, from),
  }));
  if (onlyTypes) return structs;
  const functions: Completion[] = info.functions.map((f) => ({
    label: f.name, type: "function", detail: f.returns ? `→ ${f.returns}` : "func",
    info: docText(f.summary, f.doc, from) + `\n${f.usage}`, apply: f.name + "(",
  }));
  const constants: Completion[] = info.constants.map((c) => ({
    label: c.name, type: "constant", detail: c.type ? `constant ${c.type}` : "constant", info: docText(c.summary, c.doc, from),
  }));
  return [...functions, ...structs, ...constants];
}

/** يضيف إلى مخطط الملف هياكل الوحدات المستوردة ودوالها: باسمها المؤهَّل دائماً، وباسمها المباشر ما لم يحجبه الملف. */
export function extendOutline(outline: Outline, modules: Map<string, ModuleInfo>): Outline {
  const structs = new Map(outline.structs);
  const functions = new Map(outline.functions);
  for (const [module, info] of modules) {
    for (const s of info.structs) {
      const fields = s.fields.map((f) => ({ name: f.name, type: f.type }));
      structs.set(`${module}.${s.name}`, { name: `${module}.${s.name}`, fields });
      if (!structs.has(s.name)) structs.set(s.name, { name: s.name, fields });
    }
    for (const f of info.functions) {
      const fn = { name: f.name, params: f.params, returns: f.returns };
      functions.set(`${module}.${f.name}`, fn);
      if (!functions.has(f.name)) functions.set(f.name, fn);
    }
  }
  return { ...outline, structs, functions };
}

/** موضع الإكمال من نص السطر قبل الكلمة التي تُكتب (خارج النصوص والتعليقات). */
/** سطر تصريح دالة خارجية؟ يرجع ما بعد «خارجي ["مكتبة"]» (سطر تعريف دالة عادي)، أو null. */
export function externRest(before: string, tables: LanguageTables): string | null {
  const word = new RegExp(`^[ \\t]*(${tables.identChars}+)[ \\t]+`);
  let rest = before;
  let m = word.exec(rest);
  if (m && tables.modifierWords.has(m[1])) {          // خاص خارجي ...
    rest = rest.slice(m[0].length);
    m = word.exec(rest);
  }
  if (!m || !tables.externWords.has(m[1])) return null;
  return rest.slice(m[0].length).replace(/^"[^"]*"[ \t]+/, "");
}

export function completionPlace(before: string, tables: LanguageTables): CompletionPlace {
  const id = `${tables.identChars}+`;
  const extern = externRest(before, tables);
  if (extern !== null && extern.trim() !== "") return completionPlace(extern, tables);
  if (/\.[ \t]*$/.test(before) && !/\.\.[ \t]*$/.test(before)) return "member";
  if (before.trim() === "") return "statement";
  // بعد كلمة الاستيراد: اسم الوحدة
  const lead = new RegExp(`^[ \\t]*(${id})[ \\t]+$`).exec(before)?.[1];
  if (lead && tables.importWords.has(lead)) return "import";

  const first = new RegExp(`^[ \\t]*(${id})`).exec(before)?.[1];
  const kw = first ? tables.keywords.get(first) : undefined;

  // داخل قوسين مربعين بعد نوع يأخذ وسائط:  قائمة[|   قاموس[نص, |
  const open: number[] = [];
  let inString = false;
  for (let i = 0; i < before.length; i++) {
    const ch = before[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "(" || ch === "[" || ch === "{") open.push(i);
    else if (ch === ")" || ch === "]" || ch === "}") open.pop();
  }
  const innermost = open.length ? open[open.length - 1] : -1;
  if (innermost >= 0 && before[innermost] === "[") {
    const head = new RegExp(`(${id})[ \\t]*$`).exec(before.slice(0, innermost))?.[1];
    const takesArgs = tables.typeForms.size ? tables.typeForms.has(head ?? "") : tables.types.has(head ?? "");
    if (head && takesArgs) return "type";
  }

  if (first && tables.definitionWords.has(first)) {
    // معامل:  داله ف(ا |   ونوع الإرجاع:  داله ف(...) |
    if (innermost >= 0 && before[innermost] === "(" && new RegExp(`[(,][ \\t]*${id}[ \\t]+$`).test(before)) return "type";
    if (open.length === 0 && /\)[ \t]*$/.test(before)) return "type";
    return "general";
  }
  // تصريح متغير أو حقل:  اسم |    ثابت اسم |
  const declared = new RegExp(`^[ \\t]*(?:(${id})[ \\t]+)?(${id})[ \\t]+$`).exec(before);
  if (declared) {
    const [, lead, name] = declared;
    const leadOk = lead === undefined || tables.constWords.has(lead);
    const nameKw = tables.keywords.get(name);
    const plainName = !nameKw && !tables.constants.has(name) && !tables.builtins.get(name)?.reserved;
    if (leadOk && plainName && !(lead === undefined && kw && !kw.contextual)) return "type";
  }
  return "general";
}

export function completionSource(tables: LanguageTables, services?: ModuleServices) {
  const word = new RegExp(`${tables.identChars}*$`);
  const validFor = new RegExp(`^${tables.identChars}*$`);
  const staticOptions = languageCompletions(tables);
  const types = typeCompletions(tables);
  const snippets = snippetCompletions(tables);
  const digit = /^[0-9\u0660-\u0669\u06F0-\u06F9]/;

  /** وصف كل وحدة مستوردة في الملف (ما وجده المجمّع منها)، باسمها في الملف. */
  const importedModules = async (outline: Outline): Promise<Map<string, ModuleInfo>> => {
    const found = new Map<string, ModuleInfo>();
    if (!services) return found;
    await Promise.all(outline.imports.map(async (imp) => {
      const info = await services.moduleInfo(imp.spec).catch(() => null);
      if (info) found.set(imp.module, info);
    }));
    return found;
  };

  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const before = context.matchBefore(word);
    if (!before) return null;
    if (digit.test(before.text)) return null;            // عدد لا اسم
    if (insideTextOrComment(context.state, context.pos)) return null;
    const line = context.state.doc.lineAt(before.from);
    const lineBefore = line.text.slice(0, before.from - line.from);
    const place = completionPlace(lineBefore, tables);
    if (before.from === before.to && !context.explicit && place !== "member") return null;

    const text = context.state.doc.toString();
    const local = buildOutline(text, tables);
    const typed = before.text;

    if (place === "import") {
      const candidates = services ? await services.availableModules().catch(() => []) : [];
      const ORIGIN: Record<string, string> = { standard: "standard library", local: "next to the file", project: "libraries/", path: "MEEM_PATH" };
      const options: Completion[] = candidates.filter((c) => !c.shadowed).map((c) => ({
        label: c.name, type: "namespace", detail: ORIGIN[c.origin] ?? c.origin, info: c.path,
        boost: c.origin === "standard" ? 2 : c.origin === "project" ? 1 : 0,
      }));
      return options.length ? { from: before.from, options, validFor } : null;
    }

    const modules = await importedModules(local);
    if (context.aborted) return null;
    const outline = extendOutline(local, modules);

    if (place === "member") {
      const beforeDot = lineBefore.replace(/\.[ \t]*$/, "");
      const target = expressionBefore(beforeDot, tables);
      if (target === "" || digit.test(target)) return null;
      // وحدة مستوردة: أعضاؤها العلنية كما يصفها المجمّع؛ وفي موضع النوع هياكلها فقط (وحدة.هيكل)
      const module = modules.get(target);
      if (module) {
        const inType = completionPlace(beforeDot.slice(0, beforeDot.length - target.length), tables) === "type";
        const options = moduleMembers(module, inType);
        return options.length ? { from: before.from, options, validFor } : null;
      }
      // أعضاء تعداد معرَّف في الملف:  لون.احمر   شكل.دائرة(...)   نتيجة[عدد64].تم(...)
      const enumDef = local.enums.get(target.replace(/\[[^\]]*\]$/, ""));
      if (enumDef) {
        const options = enumDef.members.map((m): Completion => ({
          label: m.name, type: "enum", boost: 2,
          detail: m.fields.length ? `(${m.fields.map((f) => `${f.name} ${f.type ?? ""}`.trim()).join(", ")})` : "member",
          info: `member of the enum ${enumDef.name}`,
        }));
        return options.length ? { from: before.from, options, validFor } : null;
      }
      const type = typeOfExpression(target, outline, tables);
      // حقول صف (0.14):  ن = قسم(7, 2)  ثم  ن.خارج
      const tuple = tupleFields(type, tables);
      if (tuple.length) {
        const options = tuple.map((f): Completion => ({ label: f.name, type: "property", detail: f.type ?? "field", info: "field of the tuple", boost: 2 }));
        return { from: before.from, options, validFor };
      }
      const struct = structOf(type, outline);
      const options: Completion[] = [];
      if (struct) {
        for (const f of struct.fields) {
          options.push({ label: f.name, type: "property", detail: f.type ?? "field", info: `field of the struct ${struct.name}`, boost: 2 });
        }
      } else {
        // تعذّر استنباط النوع: حقول كل هياكل الملف
        const seen = new Set<string>();
        for (const s of local.structs.values()) {
          for (const f of s.fields) {
            if (seen.has(f.name)) continue;
            seen.add(f.name);
            options.push({ label: f.name, type: "property", detail: `${f.type ?? "field"} · ${s.name}` });
          }
        }
      }
      return options.length ? { from: before.from, options, validFor } : null;
    }

    // الوحدات المستوردة بأسمائها، وأعضاؤها العلنية (متاحة مباشرة بعد الاستيراد ما لم يحجبها الملف)
    const moduleNames: Completion[] = [...modules.keys()].map((m) => ({ label: m, type: "namespace", detail: "imported module", boost: 1 }));

    if (place === "type") {
      const structs: Completion[] = [...local.structs.values()].map((s) => ({
        label: s.name, type: "class", detail: "struct", boost: 1,
      }));
      const taken = new Set(structs.map((s) => s.label));
      const imported = [...modules.values()].flatMap((m) => moduleMembers(m, true)).filter((o) => !taken.has(o.label) && taken.add(o.label));
      // في توقيع «خارجي»: أنواع تواقيع الدوال الخارجية أيضاً (بعضها لا يُكتب إلا هناك)
      const known = new Set(types.map((t) => t.label));
      const externTypes: Completion[] = externRest(lineBefore, tables) === null ? [] :
        [...tables.externTypes].filter(([w]) => !known.has(w)).map(([w, c]) => ({ label: w, type: "type", detail: `C type: ${c}` }));
      return { from: before.from, options: [...structs, ...imported, ...moduleNames, ...types, ...externTypes], validFor };
    }

    const symbols = documentSymbols(text, tables, local)
      // الاسم الذي يُكتب الآن لأول مرة ليس اقتراحاً
      .filter((s) => s.label !== typed || countOccurrences(text, typed) > 1);
    const taken = new Set(symbols.map((s) => s.label));
    const imported = [...modules.values()].flatMap((m) => moduleMembers(m, false)).filter((o) => !taken.has(o.label) && taken.add(o.label));
    for (const m of moduleNames) taken.add(m.label);
    return {
      from: before.from,
      options: [
        ...symbols,
        ...imported,
        ...moduleNames,
        ...staticOptions.filter((o) => !taken.has(o.label)),
        ...(place === "statement" ? snippets : []),
      ],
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
  if (b.returns) lines.push(`returns: ${b.returns}`);
  if (b.aliases.length) lines.push(`also written: ${b.aliases.join(", ")}`);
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
    else if (tables.types.has(text)) dom = tooltipDom(`the type ${text}`, [tables.types.get(text)!]);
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
