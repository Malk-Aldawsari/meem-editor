// أدوات مشتركة للاختبارات: وصف اللغة من المجمّع الحقيقي، وتقطيع نص بمحلل المحرر.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { LanguageInfo, LanguageTables, buildTables } from "../src/language/info";
import { StringStream } from "@codemirror/language";
import { buildMode } from "../src/language/mode";
import { CheckResult } from "../src/language/diagnostics";

/** الأمر meem الذي تُجرى عليه الاختبارات (يحدده tests/run.mjs). */
export const MEEM = process.env.MIM_MEEM ?? "meem";
/** البرامج المرجعية في مصدر المجمّع (tests/programs)، إن توفّر المصدر؛ وإلا تُتخطى الاختبارات التي تحتاجها. */
export const PROGRAMS = process.env.MIM_PROGRAMS ?? "";
export const HAS_PROGRAMS = PROGRAMS !== "" && existsSync(PROGRAMS);

const ENV = { ...process.env, PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };

/** يشغّل المجمّع ويرجع مخرجاته ورمز خروجه (لا يرمي عند رمز خروج غير صفري). */
export function compiler(args: string[], input = "", cwd = process.cwd()) {
  const r = spawnSync(MEEM, args, { cwd, env: ENV, input, encoding: "utf-8" });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/**
 * مفسّر بايثون ومجلد حزمة المجمّع المثبَّت، من مشغّل meem نفسه (لمقارنة التلوين برموز المجمّع الداخلية).
 * null إن لم يكن المشغّل بالصيغة التي يكتبها install.py.
 */
export function compilerInternals(): { python: string; lib: string } | null {
  try {
    const launcher = readFileSync(MEEM, "utf-8");
    const python = /^#!(.+)$/m.exec(launcher)?.[1].trim();
    const lib = /sys\.path\.insert\(0, '([^']+)'\)/.exec(launcher)?.[1];
    return python && lib ? { python, lib } : null;
  } catch {
    return null;
  }
}

let cached: LanguageTables | null = null;

export function languageInfo(): LanguageInfo {
  return JSON.parse(execFileSync(MEEM, ["--list-keywords", "--json"], { env: ENV, encoding: "utf-8" })) as LanguageInfo;
}

export function tables(): LanguageTables {
  return (cached ??= buildTables(languageInfo()));
}

/** فحص نص عبر stdin؛ path اسم الملف أو مساره (الاستيراد يُحل نسبةً إليه). */
export function check(source: string, extra: string[] = [], path = "اختبار.م"): CheckResult {
  return JSON.parse(compiler(["--check", "--json", "--stdin", path, ...extra], source).stdout) as CheckResult;
}

export interface Tok { text: string; kind: string; from: number; to: number; line: number }

/**
 * رموز النص بفئاتها كما يقطّعها محلل المحرر، رمزاً رمزاً (شجرة الصيغة تدمج المتجاور من الفئة نفسها،
 * فنقود المحلل مباشرة سطراً سطراً كما يفعل StreamLanguage).
 */
export function tokenize(source: string, t: LanguageTables = tables()): Tok[] {
  const parser = buildMode(t).streamParser;
  const state = parser.startState!(t.indentUnit);
  const out: Tok[] = [];
  let offset = 0;
  source.split("\n").forEach((text, index) => {
    if (text === "") {
      parser.blankLine?.(state, t.indentUnit);
    } else {
      const stream = new StringStream(text, t.info.indent.tab_width, t.indentUnit);
      while (!stream.eol()) {
        stream.start = stream.pos;
        const kind = parser.token(stream, state);
        if (stream.pos === stream.start) throw new Error(`المحلل لم يتقدم عند ${index + 1}:${stream.pos + 1}`);
        const last = out[out.length - 1];
        if (kind === "langString" && last?.kind === "String" && last.to === offset + stream.start) {
          last.text += stream.current();        // أجزاء النص الواحد تُعرض رمزاً واحداً
          last.to = offset + stream.pos;
        } else if (kind) {
          out.push({
            text: stream.current(), kind: kind.replace(/^lang/, ""),
            from: offset + stream.start, to: offset + stream.pos, line: index + 1,
          });
        }
      }
    }
    offset += text.length + 1;
  });
  return out;
}

/** «نص:فئة» لكل رمز، بترتيبه — صيغة مقروءة للمقارنة في الاختبارات. */
export const kinds = (source: string) => tokenize(source).map((t) => `${t.text}:${t.kind}`);

/** فئة أول ظهور (أو الظهور رقم nth) لنص رمز. */
export function kindOf(source: string, text: string, nth = 0): string | undefined {
  return tokenize(source).filter((t) => t.text === text)[nth]?.kind;
}
