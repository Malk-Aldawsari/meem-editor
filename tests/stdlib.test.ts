// الوحدات القياسية والدوال المدمجة: التلوين والإكمال يأخذانها من المجمّع (--list-keywords و--list-modules
// و--list-module) دون أي قائمة مكتوبة في المحرر. البرنامج المستعمل: tests/e2e/fixtures/وحدات_قياسية.م.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { ModuleCandidate, ModuleInfo, ModuleServices, completionSource } from "../src/language/assist";
import { buildMode } from "../src/language/mode";
import { check, compiler, tables, tokenize } from "./helpers";

const ROOT = process.cwd();
// البرنامج بصيغة ميم 0.17؛ ومع مجمّع لا يعلن collections-library (0.10 المثبَّت الآن) نسخته القديمة (تُحذف عند التثبيت)
const FIXTURE = join(ROOT, tables().info.features.includes("collections-library") ? "tests/e2e/fixtures/وحدات_قياسية.م" : "tests/e2e/fixtures-0.10/وحدات_قياسية.م");
const PROGRAM = readFileSync(FIXTURE, "utf-8");
const json = <T>(args: string[]) => JSON.parse(compiler([...args, "--json"]).stdout) as T;
const STANDARD = json<{ modules: ModuleCandidate[] }>(["--list-modules"]).modules.filter((m) => m.origin === "standard");
const describe = (name: string) => json<ModuleInfo>(["--list-module", name]);
const members = (info: ModuleInfo) => [...info.functions, ...info.structs, ...info.constants].map((m) => m.name);

const services: ModuleServices = {
  moduleInfo: async (spec) => {
    const r = compiler(["--list-module", spec, "--json"]);
    return r.code === 0 ? (JSON.parse(r.stdout) as ModuleInfo) : null;
  },
  availableModules: async () => json<{ modules: ModuleCandidate[] }>(["--list-modules"]).modules,
};

/** اقتراحات الإكمال عند العلامة | في سطر يُلحق بالبرنامج. */
function complete(program: string, lastLine: string, explicit = false): Promise<CompletionResult | null> {
  const t = tables();
  const state = EditorState.create({ doc: program + lastLine.replace("|", ""), extensions: [buildMode(t)] });
  return completionSource(t, services)(new CompletionContext(state, program.length + lastLine.indexOf("|"), explicit));
}
const labels = (r: CompletionResult | null) => (r?.options ?? []).map((o) => o.label);

test("البرنامج يستعمل كل وحدة قياسية يعلنها المجمّع، وكل دالة مدمجة جديدة، والمجمّع يقبله", () => {
  assert.ok(STANDARD.length >= 1, "لا وحدات قياسية في --list-modules");
  for (const module of STANDARD) assert.ok(PROGRAM.includes(`استورد ${module.name}\n`), `البرنامج لا يستورد ${module.name}`);
  // كل دالة من وحدات النظام والملفات والعشوائي مستعملة (الرياضيات كثيرة: عيّنة منها وثابت)
  for (const module of STANDARD) {
    const info = describe(module.name);
    const used = members(info).filter((name) => PROGRAM.includes(`${module.name}.${name}`));
    assert.ok(info.functions.length > 6 ? used.length >= 5 : used.length === members(info).length, `${module.name}: المستعمل ${used} من ${members(info)}`);
  }
  const result = check(PROGRAM, [], FIXTURE);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.ok, true);
});

test("التلوين: كل دالة مدمجة يعلنها المجمّع تُلوَّن دالة مدمجة، وأعضاء الوحدات أسماء كاملة ولو بتشكيل", () => {
  const t = tables();
  const toks = tokenize(PROGRAM);
  for (const builtin of t.info.builtins) {
    const kind = tokenize(`س = ${builtin.name}()`).find((k) => k.text === builtin.name)?.kind;
    assert.ok(kind && /builtin/i.test(kind), `${builtin.name}: ${kind}`);
  }
  // ما ورد منها في البرنامج لُوّن كذلك (انتهى_الدخل الجديدة بينها)
  const seen = new Set(toks.filter((k) => /builtin/i.test(k.kind)).map((k) => k.text));
  for (const name of ["انتهى_الدخل", "اطبع", "اقرأ", "طول"]) {
    assert.ok(t.info.builtins.some((b) => b.name === name), `المجمّع لا يعلن ${name}`);
    assert.ok(seen.has(name), `${name} لم تُلوَّن دالة مدمجة في البرنامج: ${[...seen]}`);
  }
  // كل عضو مستعمل «وحدة.عضو» رمز واحد بعد النقطة (لا يُقطع عند التشكيل كما في «انهِ»)
  for (const module of STANDARD) {
    for (const name of members(describe(module.name))) {
      if (!PROGRAM.includes(`${module.name}.${name}(`)) continue;
      const line = PROGRAM.split("\n").find((l) => l.includes(`${module.name}.${name}(`))!;
      const texts = tokenize(line).map((k) => k.text);
      const found = texts.some((text, at) => text === module.name && texts[at + 1] === "." && texts[at + 2] === name && texts[at + 3] === "(");
      assert.ok(found, `${module.name}.${name}: ${texts}`);
    }
  }
  // كلمة الاستيراد كلمة مفتاحية من المجمّع، والتعليق والنص بفئتيهما
  assert.ok(/keyword/i.test(toks.find((k) => k.text === "استورد")!.kind));
  assert.ok(toks.some((k) => /comment/i.test(k.kind)) && toks.some((k) => /string/i.test(k.kind)));
});

test("الإكمال: بعد «استورد» كل الوحدات القياسية، وبعد «وحدة.» أعضاؤها كما في --list-module", async () => {
  const offered = labels(await complete("", "استورد |", true));
  for (const module of STANDARD) assert.ok(offered.includes(module.name), `${module.name} ليست في اقتراحات الاستيراد: ${offered}`);
  const imports = STANDARD.map((m) => `استورد ${m.name}\n`).join("");
  for (const module of STANDARD) {
    const info = describe(module.name);
    assert.deepEqual(labels(await complete(imports, `س = ${module.name}.|`)).sort(), members(info).sort(), module.name);
  }
  // داخل البرنامج نفسه، وبعد حرف من اسم العضو
  const system = STANDARD.find((m) => describe(m.name).functions.some((f) => f.name === "وسائط"));
  if (system) assert.ok(labels(await complete(PROGRAM.replace(/\n[^\n]*انهِ\(0\)\n$/, "\n"), `ق = ${system.name}.وس|`)).includes("وسائط"));
  // الإكمال العام يعرض كل دالة مدمجة يعلنها المجمّع
  const general = labels(await complete(imports, "س = |", true));
  for (const builtin of tables().info.builtins) assert.ok(general.includes(builtin.name), builtin.name);
});

test("لا قائمة مكتوبة في المحرر: لا اسم وحدة قياسية ولا دالة منها ولا دالة مدمجة جديدة في مصدره", () => {
  const sources: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (name !== "e2e") walk(path); }
      else if (/\.(ts|tsx|rs)$/.test(name)) sources.push(path);
    }
  };
  walk(join(ROOT, "src"));
  walk(join(ROOT, "src-tauri/src"));
  assert.ok(sources.length > 20, `ملفات المصدر: ${sources.length}`);
  const words = new Set<string>(["انتهى_الدخل"]);
  for (const module of STANDARD) {
    words.add(module.name);
    for (const name of members(describe(module.name))) if (name.length > 3) words.add(name);
  }
  const hits: string[] = [];
  for (const path of sources) {
    // التعليقات والأمثلة في نص الاختبارات داخل ملفات Rust ليست قوائم: نفحص القيم النصية وحدها («"كلمة"» كاملة)
    const text = readFileSync(path, "utf-8");
    for (const word of words) {
      if (new RegExp(`["'\`]${word}["'\`]`).test(text)) hits.push(`${path.slice(ROOT.length + 1)}: ${word}`);
    }
  }
  assert.deepEqual(hits, []);
});
