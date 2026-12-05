// أخطاء التشغيل في مخرجات برنامج انتهى (من الطرفية)، لقائمة المشاكل. لا يبلّغها `--check --json` (لا تنفيذ فيه):
// يطبعها البرنامج على stderr عند الخطأ برمز 3، كهذين:
//   [خطأ تشغيل E0429] سطر 6:7 - استعمال القائمة أو القاموس بعد التحرير (أُنشئت في السطر 2 وحُرّرت في السطر 4)
//   [خطأ تشغيل E0430] رئيسي.م:7:1 - استعمال النص بعد التحرير (أُنشئت في <stdlib>/مسارات.م:29 وحُرّرت في رئيسي.م:6)
// ومنذ ميم 0.10.0 (الكاشف افتراضي في التشغيل المباشر) تحمل E0429 وE0430 موضعي الإنشاء والتحرير: يصيران «مواضع
// مرتبطة» (created/freed) تُعرض في الصف نفسه وتُعلَّم في المحرر.
import type { CompilerDiagnostic } from "./diagnostics";
import { Problem, RelatedLocation, baseName, dirOf, resolvePath } from "./problems";

// منذ 0.18:  [runtime error E0429] line 6:7 - ... (it was made on line 2 and freed on line 4)
//            [runtime error E0430] app.me:7:1 - ... (it was made at <stdlib>/path.me:29 and freed at app.me:6)
const HEAD = /^\[runtime error(?: (E\d{4}))?\] (?:line (\d+):(\d+)|(.+?):(\d+):(\d+)) - (.+)$/;
// خطأ تشغيل بلا موضع (E0342 تجاوز عمق العودية): للملف كله
const BARE = /^\[runtime error(?: (E\d{4}))?\] (.+)$/;
const PLACES = /\s*\(it was made (?:on|at) (.+?) and freed (?:on|at) (.+?)\)\s*$/;
const PLACE = /^(?:line (\d+)|(.+):(\d+))$/;

/** اسم الملف كما طبعه البرنامج إلى اسمه في المشروع: نسبةً لمجلد الملف المشغَّل؛ <stdlib>/... ليس في المشروع. */
function fileIn(main: string, printed: string): string | null {
  if (printed === baseName(main)) return main;
  if (printed.startsWith("<")) return null;
  return resolvePath(dirOf(main), printed);
}

function place(main: string, text: string, kind: string): RelatedLocation | null {
  const m = PLACE.exec(text.trim());
  if (!m) return null;
  if (m[1]) return { kind, file: main, label: baseName(main), line: Number(m[1]), column: 1 };
  return { kind, file: fileIn(main, m[2]), label: m[2], line: Number(m[3]), column: 1 };
}

function bareProblem(main: string, id: string | undefined, message: string): Problem {
  const diag: CompilerDiagnostic = {
    id: id ?? null, severity: "error", phase: "runtime", phase_label: "runtime", message,
    line: 0, column: 0, length: 0, hint: null, notes: [], file: baseName(main), path: null,
  };
  return { main, file: main, label: baseName(main), diag, related: [] };
}

/** أخطاء التشغيل في أسطر المخرجات (أسطر منطقية كاملة). main: الملف المشغَّل باسمه في المشروع. */
export function parseRuntimeErrors(lines: string[], main: string): Problem[] {
  const out: Problem[] = [];
  for (const raw of lines) {
    const m = HEAD.exec(raw.trim());
    if (!m) {
      const bare = BARE.exec(raw.trim());
      if (bare) out.push(bareProblem(main, bare[1], bare[2]));
      continue;
    }
    const [, id, line, column, printedFile, fileLine, fileColumn, rest] = m;
    const related: RelatedLocation[] = [];
    let message = rest;
    const places = PLACES.exec(rest);
    if (places) {
      const created = place(main, places[1], "created");
      const freed = place(main, places[2], "freed");
      if (created && freed) {
        related.push(created, freed);
        message = rest.slice(0, places.index);
      }
    }
    const file = printedFile ? fileIn(main, printedFile) : main;
    const diag: CompilerDiagnostic = {
      id: id ?? null,
      severity: "error",
      phase: "runtime",
      phase_label: "runtime",
      message,
      line: Number(line ?? fileLine),
      column: Number(column ?? fileColumn),
      length: 1,
      hint: null,
      notes: [],
      file: printedFile ?? baseName(main),
      path: null,
    };
    out.push({ main, file, label: printedFile ?? baseName(main), diag, related });
  }
  return out;
}

/**
 * مخرجات آخر تشغيل من أسطر الطرفية: ما بعد آخر سطر فيه أمر التشغيل نفسه (صداه بعد المحث)؛ وإن لم يوجد (مخرجات
 * أطول مما قُرئ) فالأسطر كلها.
 */
export function outputAfter(lines: string[], command: string): string[] {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].includes(command)) return lines.slice(i + 1);
  }
  return lines;
}
