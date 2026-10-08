// ربط تشخيصات المجمّع بملفاتها في برنامج متعدد الملفات (--check --json نسخة 2: حقل file لكل تشخيص).
//
// أسماء الملفات عند المجمّع نسبية لمجلد الملف الرئيسي المفحوص (والرئيسي باسمه وحده)؛ هنا تُحوَّل
// إلى أسماء نسبية لمجلد المشروع كما يعرفها المحرر. والملاحظات التي تذكر موضعاً في ملف آخر
// («في عامة.م، سطر 3: ...»، «استُورد من رئيسي.م، سطر 2») تصير مواضع مرتبطة تُعرض في ذلك الملف أيضاً.
import { CompilerDiagnostic } from "./diagnostics";

export const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);
export const dirOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

/** مسار نسبي لمجلد ما ← اسم نسبي للمشروع؛ null إن كان مطلقاً أو يخرج من المشروع. */
export function resolvePath(dir: string, relative: string): string | null {
  if (relative === "" || relative.startsWith("/") || /^[A-Za-z]:[\\/]/.test(relative)) return null;
  const parts = dir ? dir.split("/") : [];
  for (const part of relative.replace(/\\/g, "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

/** اسم ملف كما يكتبه المجمّع في فحص الملف main ← اسمه في المشروع (null لملف من خارجه). */
export function resolveFile(main: string, file: string | undefined | null): string | null {
  if (!file || file === baseName(main)) return main;
  return resolvePath(dirOf(main), file);
}

export interface RelatedLocation {
  /** الملف في المشروع، أو null إن كان خارجه. */
  file: string | null;
  /** اسم الملف كما كتبه المجمّع. */
  label: string;
  line: number;
  /** نص الملاحظة كاملاً. */
  note: string;
}

export interface Problem {
  /** الملف الرئيسي الذي فُحص فظهر هذا التشخيص. */
  main: string;
  file: string | null;
  label: string;
  diag: CompilerDiagnostic;
  related: RelatedLocation[];
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** المواضع المذكورة في ملاحظة: «... ملف.م، سطر N ...». */
export function noteLocations(note: string, extension: string): { label: string; line: number }[] {
  const pattern = new RegExp(`([^\\s،,:«»"'()]+${escapeRegExp(extension)})[،,] سطر (\\d+)`, "g");
  return [...note.matchAll(pattern)].map((m) => ({ label: m[1], line: Number(m[2]) }));
}

export function buildProblems(main: string, diagnostics: CompilerDiagnostic[], extension: string): Problem[] {
  return diagnostics.map((diag) => ({
    main,
    file: resolveFile(main, diag.file),
    label: diag.file ?? baseName(main),
    diag,
    related: (diag.notes ?? []).flatMap((note) =>
      noteLocations(note, extension).map((loc) => ({ ...loc, file: resolveFile(main, loc.label), note }))),
  }));
}

const keyOf = (p: Problem) => `${p.file ?? p.label}\u0000${p.diag.line}\u0000${p.diag.column}\u0000${p.diag.severity}\u0000${p.diag.message}`;

/** يدمج نتائج أكثر من فحص (الملف المعروض، والملف الرئيسي الذي يستورده) بلا تكرار. */
export function mergeProblems(...lists: Problem[][]): Problem[] {
  const seen = new Set<string>();
  return lists.flat().filter((p) => {
    const key = keyOf(p);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * العلامات التي تُرسم في ملف واحد: تشخيصاته هو، وما يرتبط به من تشخيصات ملفات أخرى —
 *   - في الملف الرئيسي عند سطر الاستيراد: خطأ الملف المستورَد، بشدته (ليُرى من الملف الذي يُشغَّل).
 *   - في المكتبة عند السطر الذي سبّب خطأً ظهر عند موضع الاستدعاء: ملاحظة.
 */
export function markersFor(file: string, problems: Problem[]): CompilerDiagnostic[] {
  const out: CompilerDiagnostic[] = [];
  for (const p of problems) {
    if (p.file === file) out.push(p.diag);
    for (const r of p.related) {
      if (r.file !== file || (p.file === file && r.line === p.diag.line)) continue;
      const elsewhere = `${p.label}:${p.diag.line}`;
      out.push({
        severity: file === p.main && p.file !== file ? p.diag.severity : ("info" as CompilerDiagnostic["severity"]),
        phase: p.diag.phase,
        phase_label: `${p.diag.phase_label} في ${elsewhere}`,
        message: p.diag.message,
        line: r.line, column: 1, length: Number.MAX_SAFE_INTEGER,
        hint: null, notes: [r.note],
        wholeLine: true,
      });
    }
  }
  return out;
}

export function countProblems(problems: Problem[]) {
  const errors = problems.filter((p) => p.diag.severity === "error").length;
  return { errors, warnings: problems.filter((p) => p.diag.severity === "warning").length };
}
