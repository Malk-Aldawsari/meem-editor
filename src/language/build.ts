// أمر «بناء»: ملف تنفيذي مستقل من الملف الحالي (meem build --json). هنا ما لا يحتاج الواجهة: الاسم الافتراضي
// للناتج، التحقق المبكر من اسمه (الخلفية هي المرجع)، سطر تشغيله في الطرفية، ووصف النتيجة.
import { shellQuote } from "../terminal/keys";
import { CheckResult } from "./diagnostics";

/** وصف الناتج في خرج البناء (عقد الأدوات). */
export interface BuildInfo {
  output: string;
  object: boolean;
  static: boolean | null;
  linker: string | null;
  target: string | null;
  libraries: string[];
  /** بُني بـ ‎-O‎ (يذكره المجمّع منذ 0.5.2). */
  optimized?: boolean;
}

/** خرج `meem build --json`: تشخيصات بصيغة الفحص، و build (null إن فشل البناء). */
export interface BuildResult extends CheckResult { build: BuildInfo | null }

/** هل يعلن المجمّع دعم البناء؟ (features في وصف اللغة.) بلا إعلان لا يظهر الأمر. */
export const supportsBuild = (features: string[]) => features.includes("build");

/** خيار «محسّن» في نافذة البناء: يُمرَّر إلى meem build حين يعلن المجمّع الميزة build-opt (الخلفية هي المرجع). */
export const OPTIMIZE_FLAG = "-O";
/** منذ 0.6.0 (الميزة build-o0): البناء محسَّن افتراضياً، و«محسّن» يُلغى بهذا الخيار. */
export const OPTIMIZE_OFF_FLAG = "-O0";
/** تعليمات معالج هذا الجهاز (الميزة cpu-native): خيار دائم في الإعدادات يُمرَّر عند البناء. */
export const CPU_NATIVE_FLAG = "--cpu=native";

/** الاسم الافتراضي للناتج: اسم المصدر بلا امتداده، بجواره. */
export function defaultOutput(source: string, extension: string): string {
  return source.endsWith(extension) ? source.slice(0, -extension.length) : `${source}.out`;
}

/** لماذا لا يصلح هذا الاسم ناتجاً (أو null). مسار نسبي داخل المشروع. */
export function outputProblem(output: string, source: string, extension: string): string | null {
  const name = output.trim();
  if (name === "") return "Type the output file name";
  if (name.startsWith("/") || name.includes("\\") || name.split("/").some((part) => part === "" || part === "." || part === "..")) {
    return "The output name is a relative path inside the project, with no '..' and no leading '/'";
  }
  if (name === source || name.endsWith(extension)) return `The output cannot be a source file (${extension}): it would be overwritten`;
  const last = name.slice(name.lastIndexOf("/") + 1);
  if (last.startsWith("-")) return "A name cannot start with '-'";
  if (/[:*?"<>|\u0000-\u001f]/.test(last)) return "The name has a character that is not allowed";
  return null;
}

/** المسار كما يُعرض ويُشغَّل: نسبي للمشروع إن كان داخله. */
export function relativeOutput(output: string, projectDir: string): string {
  const root = projectDir.replace(/\/+$/, "");
  return root && output.startsWith(`${root}/`) ? output.slice(root.length + 1) : output;
}

/** سطر تشغيل الناتج في طرفية مجلدها المشروع: «./مسار» مقتبساً للصدفة. */
export function runLine(output: string, projectDir: string): string {
  const relative = relativeOutput(output, projectDir);
  return shellQuote(relative.startsWith("/") ? relative : `./${relative}`);
}

/** وصف قصير لما بُني. */
export function describeBuild(build: BuildInfo): string {
  if (build.object) return "object file (not linked)";
  const parts = [build.static ? "static: runs without Meem or libraries" : "dynamic: depends on the system C library"];
  if (build.optimized) parts.push("optimized");
  if (build.target) parts.push(build.target);
  if (build.libraries.length) parts.push(`C libraries: ${build.libraries.join(", ")}`);
  return parts.join(" · ");
}
