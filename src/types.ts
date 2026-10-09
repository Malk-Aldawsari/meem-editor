export const SOURCE_EXT = ".م";

/** ملف في قائمة المشروع (الاسم فقط؛ المحتوى يُقرأ عند الفتح). */
export interface FileEntry {
  name: string;
  has_input: boolean;
}

/** ملف مفتوح في المحرر. */
export interface Doc {
  name: string;
  content: string;
  /** المحتوى عند آخر تحميل أو حفظ؛ اختلافه عن content يعني «غير محفوظ». */
  saved: string;
  /** بصمة ما على القرص عند آخر تحميل/حفظ؛ null لملف جديد لم يُحفظ بعد. */
  stamp: string | null;
  /** المستخدم وافق على استبدال ملف موجود بهذا الاسم عند أول حفظ. */
  replaceExisting: boolean;
  /** «الإدخال الجاهز» الذي يُكتب إلى stdin عند بدء التشغيل (من ملف اسم.in إن وُجد). */
  input: string;
  savedInput: string;
  /** يزداد عند إعادة تحميل المحتوى من القرص، فيُعاد إنشاء المحرر بسجل تراجع جديد. */
  revision: number;
}

export interface Settings {
  project_dir: string | null;
  compiler_root: string | null;
  interpreter: string | null;
  timeout_secs: number;
  /** اختيار المستخدم الصريح لكل خيار تشغيل (--strict ...)؛ ما لم يُذكر يأخذ افتراضه. */
  run_flags: Record<string, boolean>;
  /** وسائط إضافية حرة تُلحق بأمر التشغيل. */
  extra_args: string;
  /** "dev" تطوير (الافتراضي) أو "final" نهائي (بلا خيارات التطوير). */
  run_profile: string;
  /** صدفة الطرفية؛ null = $SHELL. */
  shell: string | null;
  /** خط الطرفية (سلسلة خطوط CSS) وحجمه بالبكسل؛ null و0 = الافتراضي. */
  terminal_font: string | null;
  terminal_font_size: number;
}

/** خيار تشغيل يعلن عنه المجمّع الحالي في نص مساعدته. */
export interface CompilerOption {
  flag: string;
  description: string;
  /** خيار تطوير: مفعّل افتراضياً في وضع «تطوير» ولا يُمرَّر في «نهائي». */
  dev_only: boolean;
}

export interface RunOptions {
  options: CompilerOption[];
  effective: string[];
}

/** ناتج «إصلاح الصيغة القديمة» (المجمّع --fix على نسخة مؤقتة). */
export interface FixResult {
  fixed: string | null;
  report: string;
  code: number | null;
}

export interface RunStarted {
  run_id: number;
  args: string[];
}

export interface EnvInfo {
  interpreter: string;
  source: string;
  python_version: string;
  llvmlite_version: string;
  compiler_found: boolean;
  error: string | null;
}

export interface LoadedFile {
  content: string;
  stamp: string;
  input: string | null;
}

export interface SaveResult {
  status: "saved" | "conflict" | "exists";
  stamp: string;
}

export type SegmentKind = "stdout" | "stderr" | "stdin" | "system";

export interface Segment {
  kind: SegmentKind;
  text: string;
}

/** كتلة من أسطر المخرجات. الكتل المغلقة لا يُعاد رسمها، فتبقى الواجهة سريعة مع المخرجات الطويلة. */
export interface OutputBlock {
  id: number;
  segs: Segment[];
  chars: number;
  closed: boolean;
}

export type RunKind =
  | "idle" | "running" | "ok" | "warnings" | "compile" | "runtime"
  | "internal" | "stopped" | "timeout" | "crashed" | "other";

export interface RunStatus {
  kind: RunKind;
  label: string;
  code: number | null;
}

export interface OutputEvent {
  run_id: number;
  stream: "stdout" | "stderr";
  text: string;
}

export interface ExitEvent {
  run_id: number;
  code: number | null;
  reason: "exited" | "stopped" | "timeout" | "closed";
  duration_ms: number;
}

/** يطابق قواعد الخلفية (files.rs)؛ الخلفية هي المرجع والواجهة تعطي الرسالة مبكراً. */
export function validateFileName(name: string): string | null {
  if (!name.endsWith(SOURCE_EXT)) return "اسم الملف يجب أن ينتهي بالامتداد .م";
  const stem = name.slice(0, -SOURCE_EXT.length);
  if (stem.slice(stem.lastIndexOf("/") + 1).trim() === "") return "اكتب اسماً للملف قبل الامتداد .م";
  if (name.includes("\\") || name.includes("..") || name.startsWith("/")) {
    return "اسم الملف مسار نسبي داخل المشروع: بلا '\\' ولا '..' ولا '/' في أوله";
  }
  for (const part of name.split("/")) {
    if (part.trim() === "") return "في اسم الملف مجلد بلا اسم ('//')";
    if (part.startsWith("-") || part.startsWith(".")) return "اسم الملف أو المجلد لا يجوز أن يبدأ بـ '-' أو '.'";
  }
  if (/[\u0000-\u001f:*?"<>|]/.test(name)) return "اسم الملف يحتوي رمزاً غير مسموح";
  return null;
}

export function isDirty(doc: Doc): boolean {
  return doc.stamp === null || doc.content !== doc.saved;
}
