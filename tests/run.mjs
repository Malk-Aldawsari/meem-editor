// يشغّل اختبارات الوحدة بلا واجهة:  npm test
// الاختبارات تُحزَم بـ vite ثم تُشغَّل بمشغّل اختبارات Node. وصف اللغة يُطلب من المجمّع الحقيقي (حزمته المثبَّتة)،
// لا من قوائم كلمات منسوخة.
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

// المجمّع: الحزمة المثبَّتة بإصدار معروف (scripts/bundle-path.sh: MEEM_BUNDLE، وإلا النسخة التي يسمّيها
// src-tauri/meem-bundle.json في ‎../.bundles‎)، لا شجرة المجمّع الحية. بجوارها لقطة البرامج المرجعية ومصدر المجمّع.
const env = { ...process.env };
const located = spawnSync("bash", [join(root, "scripts", "bundle-path.sh")], { encoding: "utf-8", env });
if (located.status !== 0) {
  console.error(`الاختبارات تحتاج حزمة المجمّع المثبَّتة:\n${located.stderr}`);
  process.exit(1);
}
const bundle = located.stdout.trim();
env.MEEM_BUNDLE = bundle;
env.MIM_MEEM = join(bundle, process.platform === "win32" ? "meem.exe" : "meem");
const pinned = (name) => (existsSync(join(bundle, "..", name)) ? resolve(bundle, "..", name) : undefined);
env.MIM_PROGRAMS ??= pinned("programs") ?? "";
env.MIM_COMPILER_SRC ??= pinned("src") ?? "";
env.MIM_HANDBOOK ??= pinned("handbook") ?? "";

const files = readdirSync(outDir).filter((f) => f.endsWith(".test.js")).map((f) => join(outDir, f));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: root, env });
process.exit(result.status ?? 1);
