// التشخيصات: تحويل خرج المجمّع (--check --json) إلى علامات داخل المحرر، مع تحليل نصي احتياطي.
import { Diagnostic } from "@codemirror/lint";
import { Text } from "@codemirror/state";

/** تشخيص واحد بالشكل الذي يطبعه المجمّع (السطر والعمود من 1، والطول بعدد الأحرف). */
export interface CompilerDiagnostic {
  severity: "error" | "warning";
  phase: string;
  phase_label: string;
  message: string;
  line: number;
  column: number;
  length: number;
  hint: string | null;
  notes: string[];
  /** نص السطر كما رآه المجمّع (في مخرجات --check --json الحديثة). */
  source_line?: string | null;
  /** اسم الملف للعرض (نسخة 2)، ومساره الكامل الذي تعتمد عليه المطابقة مع الملفات المفتوحة. */
  file?: string | null;
  path?: string | null;
  /** تحذير استشاري: يبقى تحذيراً مع --strict. */
  advisory?: boolean;
  /** معرّف الصيغة المهجورة (concat-dots ...) إن كان التحذير عن صيغة ما زالت مقبولة وستُلغى. */
  deprecated?: string | null;
  /** مواضع مرتبطة منظَّمة (عقد الأدوات): kind = origin، imported_from، first_definition ... */
  related?: { kind: string; file: string; path: string | null; line: number; column: number }[];
  /** علامة مشتقة يضعها المحرر على سطر كامل (موضع مرتبط بتشخيص في ملف آخر). */
  wholeLine?: boolean;
}

export interface ProgramFile { file: string; path: string | null; standard: boolean; main: boolean }
export interface ProgramImport {
  target: string; quoted: boolean; alias: string; module: string; line: number; column: number;
  file: string; path: string | null; standard: boolean;
}

export interface CheckResult {
  /** المسار الكامل للملف المفحوص، وما يستورده مباشرة، وكل ملفات البرنامج (فارغتان إن فشل التحميل). */
  path?: string | null;
  imports?: ProgramImport[];
  files?: ProgramFile[];
  ok: boolean;
  summary: { errors: number; warnings: number };
  diagnostics: CompilerDiagnostic[];
}

/** إزاحة UTF-16 داخل السطر لعمود معدود بالأحرف (نقاط الترميز)، كما يعدّها المجمّع. */
function unitsForChars(text: string, chars: number): number {
  let units = 0;
  for (let i = 0; i < chars && units < text.length; i++) {
    units += text.codePointAt(units)! > 0xffff ? 2 : 1;
  }
  return units;
}

/** موضع (سطر، عمود) من المجمّع ← موضع في مستند المحرر. */
export function positionOf(doc: Text, line: number, column: number): number {
  if (line < 1) return 0;
  const l = doc.line(Math.min(line, doc.lines));
  return l.from + unitsForChars(l.text, Math.max(0, column - 1) + bomShift(doc, l.number));
}

/** المجمّع يحذف علامة BOM من أول الملف قبل العدّ، وهي في مستند المحرر حرف في السطر الأول. */
function bomShift(doc: Text, line: number): number {
  return line === 1 && doc.sliceString(0, 1) === "\uFEFF" ? 1 : 0;
}

/** ما يُعرض على تشخيص فيه حقل deprecated. */
export const DEPRECATED_LABEL = "صيغة مهجورة";

export function toEditorDiagnostics(doc: Text, items: CompilerDiagnostic[]): Diagnostic[] {
  return items.map((d) => {
    let from = positionOf(doc, d.line, d.column);
    let to = from;
    if (d.wholeLine && d.line >= 1) {
      const l = doc.line(Math.min(d.line, doc.lines));
      from = l.from + (l.text.length - l.text.trimStart().length);
      to = l.to;
    } else if (d.line >= 1) {
      const l = doc.line(Math.min(d.line, doc.lines));
      const startUnits = from - l.from;
      to = l.from + unitsForChars(l.text, Math.max(0, d.column - 1) + bomShift(doc, l.number) + Math.max(1, d.length));
      to = Math.min(Math.max(to, Math.min(from + 1, l.to)), l.to);
      if (startUnits >= l.text.length) to = from;      // موضع بعد نهاية السطر (مثل ':' ناقصة)
    }
    // صيغة مهجورة صارت خطأ (--strict أو --deny-deprecated) تُعرض خطأً كغيره
    const old = Boolean(d.deprecated) && d.severity !== "error";
    const label = old ? DEPRECATED_LABEL : d.severity === "warning" ? "تحذير" : d.severity === "error" ? "خطأ" : "ملاحظة";
    const lines = [`[${label} ${d.phase_label}] ${d.message}`];
    for (const note of d.notes ?? []) lines.push(`ملاحظة: ${note}`);
    if (d.hint) lines.push(`تلميح: ${d.hint}`);
    // شدة لا يعرفها المحرر (من مجمّع أحدث) تُعرض ملاحظة لا خطأ
    const severity = d.severity === "error" || d.severity === "warning" ? d.severity : "info";
    // الصيغة المهجورة علامة مميّزة في المحرر (خط متقطع بلون آخر)، لا خط التحذير العادي
    return { from, to, severity, message: lines.join("\n"), source: "المجمّع", ...(old ? { markClass: "cm-lint-deprecated" } : {}) };
  });
}

export interface OutputLocation {
  index: number;
  length: number;
  /** اسم الملف كما في النص، أو null = ملف التشغيل نفسه. */
  file: string | null;
  line: number;
  column: number;
}

/**
 * مواضع الكود في نص المخرجات، لجعلها روابط:
 *   «ملف.م:4:6» و«ملف.م، سطر 3» (برنامج متعدد الملفات)، و«سطر 4:6»، وفي رسائل المجمّع (loose)
 *   «سطر 4» بلا عمود. extension امتداد الملفات المصدرية كما يصفه المجمّع.
 */
export function findLocations(text: string, extension: string, loose: boolean): OutputLocation[] {
  const ext = extension.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const file = `[^\\s،,:«»"'()\\[\\]]+${ext}`;
  const pattern = new RegExp(
    `(${file}):(\\d+):(\\d+)|(${file})[،,] سطر (\\d+)|سطر (\\d+)(?::(\\d+))?`, "g");
  const out: OutputLocation[] = [];
  for (const m of text.matchAll(pattern)) {
    const base = { index: m.index ?? 0, length: m[0].length };
    if (m[1]) out.push({ ...base, file: m[1], line: Number(m[2]), column: Number(m[3]) });
    else if (m[4]) out.push({ ...base, file: m[4], line: Number(m[5]), column: 1 });
    else if (m[7] || loose) out.push({ ...base, file: null, line: Number(m[6]), column: m[7] ? Number(m[7]) : 1 });
  }
  return out;
}
