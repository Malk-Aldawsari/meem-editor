// التحقق على ملفات المجمّع المرجعية: تلوين المحرر يُقارن بتحليل المجمّع نفسه (رموزه ومواضع
// الأنواع والحقول في شجرته)، وتشخيصات --check --json تقع على السطر والعمود الصحيحين.
// ملفات إضافية: MIM_CORPUS=مجلد_أو_ملف[:مجلد...]   والتقرير الكامل: MIM_CORPUS_REPORT=ملف.json
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { test } from "node:test";
import { Text } from "@codemirror/state";
import { toEditorDiagnostics } from "../src/language/diagnostics";
import { buildProblems } from "../src/language/problems";
import { HAS_PROGRAMS, PROGRAMS, Tok, check, compilerInternals, tables, tokenize } from "./helpers";


function sources(path: string): string[] {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return path.endsWith(".me") ? [path] : [];
  return readdirSync(path).sort().flatMap((name) => sources(join(path, name)));
}

interface Truth {
  unsupported?: string;
  lex_error?: string;
  parsed: boolean;
  tokens: [string, number, number][] | null;
  types: [number, number, string][];
  fields: [number, number, string][];
  named: [number, number][];
}

function truth(files: string[]): Record<string, Truth> & { unsupported?: string } {
  const internals = compilerInternals();
  if (!internals) return { unsupported: "no lqta lmsdr almjma bjwar alhzma almthbta (MIM_COMPILER_SRC)" } as never;
  const r = spawnSync(internals.python, [join(process.cwd(), "tests", "ast_truth.py")], {
    input: files.join("\n"), encoding: "utf-8", maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, PYTHONUTF8: "1", PYTHONPATH: internals.lib, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (r.status !== 0) return { unsupported: (r.stderr || "تعذّر تشغيل ast_truth.py").trim().split("\n").pop()! } as never;
  return JSON.parse(r.stdout);
}

/** فئات المحرر المقبولة لكل نوع رمز عند المجمّع. */
const ACCEPT: Record<string, string[]> = {
  STRING: ["String"], CHAR: ["Character"], NUMBER: ["Number"], FLOAT: ["Number"],
  BOOL: ["Constant"], NONE: ["Constant"], CONCAT: ["Operator"],
  OP: ["Operator", "Punctuation", "LogicOperator"], PUNCT: ["Punctuation", "Operator"],
  IDENT: ["Keyword", "LogicOperator", "Type", "Builtin", "Call", "Definition", "Variable", "Field", "Module"],
};

/** مشاكل التلوين في ملف واحد (قائمة فارغة = لا مشكلة). */
function highlightProblems(source: string, t: Truth): string[] {
  const problems: string[] = [];
  const lines = source.split("\n");
  const toks = tokenize(source);
  // عمود المجمّع يُعدّ بنقاط الترميز من 1
  const key = (tok: Tok) => {
    const lineStart = tok.from - (source.lastIndexOf("\n", tok.from - 1) + 1);
    return `${tok.line}:${[...lines[tok.line - 1].slice(0, lineStart)].length + 1}`;
  };
  const byPos = new Map(toks.map((tok) => [key(tok), tok]));
  const show = (line: number, col: number) => `${line}:${col} «${lines[line - 1]?.trim()}»`;

  const covered = toks.reduce((n, tok) => n + tok.text.replace(/\s/g, "").length, 0);
  const nonSpace = source.replace(/\s/g, "").length;
  if (covered !== nonSpace) problems.push(`ahrf no2 tsnyf: ${nonSpace - covered}`);
  if (t.lex_error || !t.tokens) return problems;       // خطأ لفظي: لا مرجع نقارن به

  for (const tok of toks) if (tok.kind === "Invalid") problems.push(`char ad not valid «${tok.text}» in ${show(tok.line, 0)}`);
  for (const [type, line, col] of t.tokens) {
    const tok = byPos.get(`${line}:${col}`);
    if (!tok) problems.push(`no char in freed at ${show(line, col)} (${type})`);
    // ثابت يعلنه المجمّع في وصف اللغة ويقرؤه محلله اسماً (المخصصان النظام والافتراضي منذ 0.7.0): يُلوَّن ثابتاً
    else if (type === "IDENT" && tok.kind === "Constant" && tables().constants.has(tok.text)) continue;
    // «!» رمز عامل عند المحلل اللفظي، وأول النوع عند المحلل النحوي (نوع إرجاع دالة قد تفشل: !عدد)
    else if (type === "OP" && tok.text === "!" && tok.kind === "Type" && t.types.some(([l, c]) => l === line && c === col)) continue;
    else if (!ACCEPT[type]?.includes(tok.kind)) problems.push(`${type} lwn ${tok.kind}: «${tok.text}» in ${show(line, col)}`);
  }
  // النص الواحد يقطّعه المحرر أجزاءً حول رموز الهروب: نعدّه رمزاً واحداً كما يعدّه المجمّع
  let significant = 0;
  let open = false;
  for (const tok of toks) {
    if (tok.kind === "Comment") continue;
    if (tok.kind !== "String" && tok.kind !== "Escape") {
      significant++;
      open = false;
    } else if (tok.kind === "String") {
      const opener = !open;
      if (opener) significant++;
      open = !(tok.text.endsWith('"') && !(opener && tok.text === '"'));
    }
  }
  if (significant !== t.tokens.length) problems.push(`count chars: freed ${significant}, almjma ${t.tokens.length}`);
  if (!t.parsed) return problems;

  const expectKind = (line: number, col: number, kind: string, what: string) => {
    const tok = byPos.get(`${line}:${col}`);
    if (tok?.kind !== kind) problems.push(`${what} lwn ${tok?.kind ?? "لا شيء"} no ${kind}: «${tok?.text}» in ${show(line, col)}`);
  };
  for (const [line, col] of t.types) {
    // نوع الصف (0.14) يبدأ عند المجمّع بقوسه: (خارج عدد64, باقي عدد64). القوس يبقى ترقيماً في المحرر، وما بداخله يُفحص
    const tok = byPos.get(`${line}:${col}`);
    if (tok?.text === "(" && tok.kind === "Punctuation") continue;
    expectKind(line, col, "Type", "kind");
  }
  for (const [line, col] of t.fields) expectKind(line, col, "Field", "field struct");
  for (const [line, col] of t.named) expectKind(line, col, "Field", "اسم في إنشاء بالأسماء");

  // والعكس: لا شيء يُلوَّن نوعاً أو حقلاً إلا ما هو كذلك عند المجمّع
  const typeAt = new Set(t.types.map(([l, c]) => `${l}:${c}`));
  const fieldAt = new Set([...t.fields, ...t.named].map(([l, c]) => `${l}:${c}`));
  toks.forEach((tok, i) => {
    if (tok.kind === "Type" && !typeAt.has(key(tok))) problems.push(`lwn nwaa wlys nwaa: «${tok.text}» in ${show(tok.line, 0)}`);
    if (tok.kind === "Field" && !fieldAt.has(key(tok)) && toks[i - 1]?.text !== ".") {
      problems.push(`lwn hqla wlys hqla: «${tok.text}» in ${show(tok.line, 0)}`);
    }
  });
  return problems;
}

/** مشاكل مواضع التشخيصات في ملف واحد (ولبرنامج متعدد الملفات: كل تشخيص يُقارن بنص ملفه هو). */
function diagnosticProblems(file: string, source: string): { errors: number; warnings: number; problems: string[] } {
  const result = check(source, [], file);
  const main = basename(file);
  const problems: string[] = [];
  const docs = new Map<string, Text>([[main, Text.of(source.split("\n"))]]);
  const docOf = (name: string): Text | null => {
    if (!docs.has(name) && existsSync(join(dirname(file), name))) {
      docs.set(name, Text.of(readFileSync(join(dirname(file), name), "utf-8").split("\n")));
    }
    return docs.get(name) ?? null;
  };
  for (const p of buildProblems(main, result.diagnostics, dirname(file))) {
    const d = p.diag;
    const where = `${p.label}:${d.line}:${d.column} ${d.message}`;
    const doc = p.file ? docOf(p.file) : null;
    if (!doc && d.path && !d.path.startsWith(dirname(file))) continue;       // وحدة قياسية أو ملف من خارج مجلد البرنامج
    if (!doc) {
      problems.push(`tshkhys in file no yathr alyh: ${where}`);
      continue;
    }
    for (const r of p.related) {
      if (r.line === 0 || r.file === null) continue;               // يشير إلى ملف لا إلى سطر، أو إلى وحدة قياسية خارج المجلد
      const other = r.file ? docOf(r.file) : null;
      if (!other || r.line < 1 || r.line > other.lines) problems.push(`pos mrtbt no yathr alyh (${r.label}, line ${r.line}): ${where}`);
    }
    if (d.line < 1) continue;                   // تشخيص بلا موضع (خطأ داخلي، ملف غير موجود): يُعرض في أول الملف
    if (d.line > doc.lines) {
      problems.push(`line outside file2: ${where}`);
      continue;
    }
    const [mark] = toEditorDiagnostics(doc, [d]);
    const line = doc.line(d.line);
    if (d.source_line !== undefined && d.source_line !== null && d.source_line !== line.text) {
      problems.push(`str line2 at almjma ykhalf line freed: ${where}`);
    }
    if (mark.from < line.from || mark.to > line.to || mark.to < mark.from) problems.push(`mark outside strha: ${where}`);
    // العمود بنقاط الترميز: العلامة تبدأ عند الحرف نفسه الذي يقصده المجمّع
    const expected = [...line.text].slice(d.column - 1, d.column - 1 + Math.max(1, d.length)).join("");
    if (doc.sliceString(mark.from, mark.to) !== expected) {
      problems.push(`mark2 by «${doc.sliceString(mark.from, mark.to)}» walmjma yqsd «${expected}»: ${where}`);
    }
    if (mark.severity !== d.severity) problems.push(`intensity mark2 ${mark.severity} no ${d.severity}: ${where}`);
  }
  return { errors: result.summary.errors, warnings: result.summary.warnings, problems };
}

test("الملفات المرجعية: لا تلوين خاطئ ولا تشخيص في غير موضعه", { skip: !HAS_PROGRAMS && !process.env.MIM_CORPUS }, () => {
  const extra = (process.env.MIM_CORPUS ?? "").split(":").filter(Boolean);
  const files = [...(HAS_PROGRAMS ? sources(PROGRAMS) : []), ...extra.flatMap(sources)];
  assert.ok(files.length > 0, `no fs refcount in ${PROGRAMS}`);
  const truths = truth(files);
  const report: Record<string, unknown>[] = [];
  const failures: string[] = [];
  let compared = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf-8");
    const name = file.startsWith(PROGRAMS) ? relative(PROGRAMS, file) : file;
    const t = truths.unsupported ? undefined : truths[file];
    const highlight = t && !t.unsupported ? highlightProblems(source, t) : [];
    if (t && !t.unsupported) compared++;
    const diag = diagnosticProblems(file, source);
    report.push({ file: name, errors: diag.errors, warnings: diag.warnings, parsed: t?.parsed ?? null, lex_error: t?.lex_error ?? null, highlight, diagnostics: diag.problems });
    for (const p of [...highlight, ...diag.problems]) failures.push(`${name}: ${p}`);
  }
  if (process.env.MIM_CORPUS_REPORT) writeFileSync(process.env.MIM_CORPUS_REPORT, JSON.stringify(report, null, 1));
  if (truths.unsupported) console.log(`// تُخطّيت مقارنة التلوين بشجرة المجمّع: ${truths.unsupported}`);
  console.log(`// ${files.length} ملفاً؛ قورن تلوين ${compared} منها برموز المجمّع؛ ${tables().info.keywords.length} كلمة مفتاحية`);
  assert.deepEqual(failures, []);
});

// أمثلة الكتاب المرجعي (docs/handbook/language في إيداع الحزمة، لقطته بجوارها): كل كتلة «ميم» تُقارن كالملفات المرجعية.
const HANDBOOK = process.env.MIM_HANDBOOK ?? "";

test("أمثلة الكتاب المرجعي (فصول اللغة): التلوين يطابق شجرة المجمّع، والتشخيصات في مواضعها", { skip: !(HANDBOOK && existsSync(join(HANDBOOK, "language"))) }, () => {
  const dir = mkdtempSync(join(tmpdir(), "mce-handbook-"));
  try {
    const files: string[] = [];
    for (const chapter of readdirSync(join(HANDBOOK, "language")).filter((f) => f.endsWith(".md")).sort()) {
      const text = readFileSync(join(HANDBOOK, "language", chapter), "utf-8");
      const blocks = [...text.matchAll(/^```ميم\n([\s\S]*?)^```/gm)].map((m) => m[1]);
      blocks.forEach((code, i) => {
        const file = join(dir, `${chapter.replace(/\.md$/, "")}-${i + 1}.m`);
        writeFileSync(file, code);
        files.push(file);
      });
    }
    assert.ok(files.length >= 13, `amthla qlyla: ${files.length}`);
    const truths = truth(files);
    const failures: string[] = [];
    let compared = 0;
    for (const file of files) {
      const source = readFileSync(file, "utf-8");
      const t = truths.unsupported ? undefined : truths[file];
      if (t && !t.unsupported) compared++;
      const highlight = t && !t.unsupported ? highlightProblems(source, t) : [];
      for (const p of [...highlight, ...diagnosticProblems(file, source).problems]) failures.push(`${basename(file)}: ${p}`);
    }
    console.log(`// أمثلة الكتاب: ${files.length} كتلة؛ قورن تلوين ${compared} منها برموز المجمّع`);
    assert.deepEqual(failures, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
