// أدوات مشتركة للاختبارات: وصف اللغة من المجمّع الحقيقي، وتقطيع نص بمحلل المحرر.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { LanguageInfo, LanguageTables, buildTables } from "../src/language/info";
import { StringStream } from "@codemirror/language";
import { buildMode } from "../src/language/mode";
import { CheckResult } from "../src/language/diagnostics";

/** المجلد الذي يحتوي حزمة my_compiler (الافتراضي: المجلد الأب للمحرر). */
export const COMPILER_ROOT = resolve(process.env.MIM_COMPILER_ROOT ?? join(process.cwd(), ".."));

export function python(): string {
  if (process.env.MIM_PYTHON) return process.env.MIM_PYTHON;
  const venv = join(COMPILER_ROOT, ".env", "bin", "python");
  return existsSync(venv) ? venv : "python3";
}

const ENV = { ...process.env, PYTHONUTF8: "1", PYTHONPATH: COMPILER_ROOT, PYTHONDONTWRITEBYTECODE: "1" };

/** يشغّل المجمّع ويرجع مخرجاته ورمز خروجه (لا يرمي عند رمز خروج غير صفري). */
export function compiler(args: string[], input = "", cwd = COMPILER_ROOT) {
  const r = spawnSync(python(), ["-m", "my_compiler.main", ...args], { cwd, env: ENV, input, encoding: "utf-8" });
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

let cached: LanguageTables | null = null;

export function languageInfo(): LanguageInfo {
  const out = execFileSync(python(), ["-m", "my_compiler.main", "--list-keywords", "--json"], {
    cwd: COMPILER_ROOT, env: ENV, encoding: "utf-8",
  });
  return JSON.parse(out) as LanguageInfo;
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
