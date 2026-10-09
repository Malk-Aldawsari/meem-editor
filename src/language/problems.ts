// ربط تشخيصات المجمّع بملفاتها في برنامج متعدد الملفات، بعقد الأدوات (--check --json نسخة 2):
// كل تشخيص يحمل path (المسار الكامل لملفه) و related (مواضع مرتبطة منظَّمة). المحرر يطابق بالمسار الكامل
// ويحوّله إلى اسم نسبي لمجلد المشروع؛ الحقل file والنصوص في notes للعرض فقط.
import { CompilerDiagnostic } from "./diagnostics";

export const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);
export const dirOf = (name: string) => (name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");

const slashes = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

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

/** مسار كامل من المجمّع ← اسم الملف في المشروع (بفاصل '/')، أو null لملف من خارجه (وحدة قياسية، MEEM_PATH). */
export function projectName(projectDir: string, path: string | null | undefined): string | null {
  if (!path) return null;
  const root = slashes(projectDir);
  const full = slashes(path);
  return full.startsWith(root + "/") ? full.slice(root.length + 1) : null;
}

export interface RelatedLocation {
  /** نوع العلاقة من العقد: origin، imported_from، first_definition، candidate، shadowed، conflicting_file ... */
  kind: string;
  /** الملف في المشروع، أو null إن كان خارجه. */
  file: string | null;
  /** اسم الملف للعرض كما كتبه المجمّع. */
  label: string;
  /** 0 حين يشير الموضع إلى ملف لا إلى سطر. */
  line: number;
  column: number;
}

export interface Problem {
  /** الملف الرئيسي الذي فُحص فظهر هذا التشخيص. */
  main: string;
  file: string | null;
  label: string;
  diag: CompilerDiagnostic;
  related: RelatedLocation[];
}

/** ما يقوله كل نوع علاقة، للعرض في قائمة المشاكل وعلى العلامة المشتقة. */
export const RELATED_LABEL: Record<string, string> = {
  origin: "موضع السبب",
  imported_from: "استُورد من",
  first_definition: "التعريف الأول",
  candidate: "تعريف محتمل",
  shadowed: "التعريف المحجوب",
  conflicting_file: "الملف المتعارض",
};

/**
 * ملف التشخيص في المشروع: من مساره الكامل (ما يعتمد عليه العقد). بعض التشخيصات تأتي بلا مسار
 * (path = null) مع اسم ملف مستورَد في file: يُحل الاسم عندئذ نسبةً لمجلد الملف المفحوص. وبلا هذا ولا ذاك
 * فالتشخيص يخص الملف المفحوص نفسه.
 */
function fileOf(main: string, diag: CompilerDiagnostic, projectDir: string): string | null {
  if (diag.path) return projectName(projectDir, diag.path);
  if (!diag.file || diag.file === baseName(main)) return main;
  return diag.file.startsWith("<") ? null : resolvePath(dirOf(main), diag.file);
}

/** main: اسم الملف المفحوص في المشروع؛ projectDir: مجلد المشروع (لمطابقة المسارات الكاملة). */
export function buildProblems(main: string, diagnostics: CompilerDiagnostic[], projectDir: string): Problem[] {
  return diagnostics.map((diag) => ({
    main,
    file: fileOf(main, diag, projectDir),
    label: diag.file ?? baseName(main),
    diag,
    related: (diag.related ?? []).map((r) => ({
      kind: r.kind, file: projectName(projectDir, r.path), label: r.file, line: r.line, column: r.column,
    })),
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
 *   - imported_from: خطأ الملف المستورَد يُرسم بشدته على سطر الاستيراد (ليُرى من الملف الذي يُشغَّل).
 *   - origin وغيره: ملاحظة على السطر المرتبط (سطر المكتبة الذي سبّب خطأً ظهر عند موضع الاستدعاء...).
 */
export function markersFor(file: string, problems: Problem[]): CompilerDiagnostic[] {
  const out: CompilerDiagnostic[] = [];
  for (const p of problems) {
    if (p.file === file) out.push(p.diag);
    for (const r of p.related) {
      if (r.file !== file || r.line < 1 || (p.file === file && r.line === p.diag.line)) continue;
      const elsewhere = `${p.label}:${p.diag.line}`;
      out.push({
        severity: r.kind === "imported_from" ? p.diag.severity : ("info" as CompilerDiagnostic["severity"]),
        phase: p.diag.phase,
        phase_label: `${p.diag.phase_label} في ${elsewhere}`,
        message: p.diag.message,
        line: r.line, column: 1, length: Number.MAX_SAFE_INTEGER,
        hint: null, notes: [`${RELATED_LABEL[r.kind] ?? r.kind}: ${p.label}، سطر ${p.diag.line}`],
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
