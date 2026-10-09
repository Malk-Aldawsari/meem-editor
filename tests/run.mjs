// يشغّل اختبارات الوحدة بلا واجهة:  npm test
// الاختبارات تُحزَم بـ vite ثم تُشغَّل بمشغّل اختبارات Node. وصف اللغة يُطلب من المجمّع الحقيقي (الأمر meem)،
// لا من قوائم كلمات منسوخة. البرامج المرجعية (tests/programs في مصدر المجمّع) من MIM_PROGRAMS إن وُجدت.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "vite";

const root = resolve(import.meta.dirname, "..");
const outDir = join(root, "node_modules", ".cache", "mim-tests");
const only = process.argv.slice(2);
const entries = readdirSync(import.meta.dirname)
  .filter((f) => f.endsWith(".test.ts") && (only.length === 0 || only.some((o) => f.includes(o))))
  .map((f) => join(import.meta.dirname, f));

rmSync(outDir, { recursive: true, force: true });
await build({
  root,
  configFile: false,
  logLevel: "error",
  build: { ssr: true, outDir, emptyOutDir: true, minify: false, rollupOptions: { input: entries } },
});

// المجمّع: الأمر meem من MIM_MEEM، وإلا من PATH؛ وإن لم يوجد وكان مصدر المجمّع بجوار المحرر (أو في
// MIM_COMPILER_ROOT) يُثبَّت منه نسخة في مجلد مؤقت لهذه الاختبارات (نسخ ملفات؛ لا يُمسّ المصدر).
const env = { ...process.env };
const which = spawnSync(process.platform === "win32" ? "where" : "which", ["meem"], { encoding: "utf-8" });
if (!env.MIM_MEEM && which.status === 0) env.MIM_MEEM = which.stdout.trim().split("\n")[0];
const source = join(resolve(env.MIM_COMPILER_ROOT ?? join(root, "..")), "my_compiler");
if (!env.MIM_MEEM && existsSync(join(source, "install.py"))) {
  const prefix = join(root, "node_modules", ".cache", "meem");
  const venv = join(source, "..", ".env", "bin", "python");
  const python = env.MIM_PYTHON ?? (existsSync(venv) ? venv : "python3");
  rmSync(prefix, { recursive: true, force: true });
  const installed = spawnSync(python, ["install.py", "--prefix", prefix, "--bin", join(prefix, "bin")], {
    cwd: source, encoding: "utf-8", env: { ...env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  if (installed.status !== 0) {
    console.error(`تعذّر تثبيت meem للاختبارات:\n${installed.stdout}${installed.stderr}`);
    process.exit(1);
  }
  env.MIM_MEEM = join(prefix, "bin", process.platform === "win32" ? "meem.cmd" : "meem");
}
if (!env.MIM_MEEM) {
  console.error("الاختبارات تحتاج المجمّع: ثبّت meem في PATH، أو حدّد MIM_MEEM (مسار الأمر) أو MIM_COMPILER_ROOT (مجلد فيه my_compiler).");
  process.exit(1);
}
if (!env.MIM_PROGRAMS && existsSync(join(source, "tests", "programs"))) env.MIM_PROGRAMS = join(source, "tests", "programs");

const files = readdirSync(outDir).filter((f) => f.endsWith(".test.js")).map((f) => join(outDir, f));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: root, env });
process.exit(result.status ?? 1);
