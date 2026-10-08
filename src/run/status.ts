// حالة التنفيذ من رمز خروج المجمّع وسبب الإنهاء، وما يُقال للمستخدم عن كل حالة.
import { ExitEvent, RunStatus } from "../types";

/** رموز خروج المجمّع: 0 نجاح، 2 خطأ في الكود قبل التنفيذ، 3 خطأ تشغيل، 1 خطأ داخلي أو سوء استخدام. */
export function classifyExit(e: ExitEvent, sawWarning: boolean): RunStatus {
  if (e.reason === "stopped") return { kind: "stopped", label: "■ أوقفه المستخدم", code: e.code };
  if (e.reason === "timeout") return { kind: "timeout", label: "⏱ انتهت المهلة", code: e.code };
  switch (e.code) {
    case 0:
      return sawWarning
        ? { kind: "warnings", label: "✅ نجح مع تحذيرات", code: 0 }
        : { kind: "ok", label: "✅ نجح", code: 0 };
    case 2:
      return { kind: "compile", label: "❌ خطأ في الكود (قبل التنفيذ)", code: 2 };
    case 3:
      return { kind: "runtime", label: "❌ خطأ أثناء التشغيل", code: 3 };
    case 1:
      return { kind: "internal", label: "🐞 خطأ داخلي في المجمّع", code: 1 };
    case null:
      return { kind: "crashed", label: "💥 انهار البرنامج (أنهاه النظام)", code: null };
    default:
      return { kind: "other", label: "❌ انتهى برمز غير متوقع", code: e.code };
  }
}

export interface ExitContext {
  /** نص مخرجات هذا التشغيل (stdout و stderr). */
  output: string;
  timeoutSecs: number;
  /** هل يعلن المجمّع عن خيار --debug، وهل كان مفعّلاً في هذا التشغيل؟ */
  debugAvailable: boolean;
  debugUsed: boolean;
}

/** أسطر توضيحية تُلحق بالمخرجات بعد سطر الحالة؛ فارغة للحالات التي تشرح نفسها. */
export function explainExit(status: RunStatus, ctx: ExitContext): string[] {
  switch (status.kind) {
    case "internal": {
      const lines = /\[خطأ داخلي/.test(ctx.output)
        ? ["هذا خلل في المجمّع نفسه وليس في برنامجك."]
        : ["رمز الخروج 1: خلل في المجمّع أو في بيئة التشغيل (المفسّر، حزمة المجمّع، الملف) وليس خطأً في كود برنامجك."];
      lines.push("انسخ الخطأ أعلاه (زر «📋 نسخ» في شريط المخرجات) مع البرنامج الذي سبّبه وأرسله لمطوّر المجمّع.");
      if (ctx.debugAvailable && !ctx.debugUsed) {
        lines.push("للتفاصيل الكاملة: فعّل الخيار ‎--debug‎ من الإعدادات ثم أعد التشغيل.");
      }
      return lines;
    }
    case "crashed":
      return [
        "أنهى نظام التشغيل العملية قبل أن تخرج برمز (انهيار في الكود المولَّد أو نفاد الذاكرة).",
        "البرنامج السليم لا ينهار هكذا: انسخ المخرجات (زر «📋 نسخ») مع البرنامج وأرسلها لمطوّر المجمّع.",
      ];
    case "timeout":
      return [`تجاوز البرنامج مهلة التشغيل (${ctx.timeoutSecs} ث) فأُوقف. المهلة تُغيَّر من الإعدادات (0 = بلا مهلة).`];
    case "other":
      return ["رمز خروج لا يعرفه المحرر؛ قد يكون المجمّع أحدث من المحرر."];
    default:
      return [];
  }
}
