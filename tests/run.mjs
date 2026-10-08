// يشغّل اختبارات الوحدة بلا واجهة:  npm test
// الاختبارات تُحزَم بـ vite ثم تُشغَّل بمشغّل اختبارات Node. وصف اللغة يُطلب من المجمّع الحقيقي
// (لا قوائم كلمات منسوخة): مكانه المجلد الأب للمحرر، أو ما يحدده MIM_COMPILER_ROOT و MIM_PYTHON.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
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

const files = readdirSync(outDir).filter((f) => f.endsWith(".test.js")).map((f) => join(outDir, f));
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", cwd: root });
process.exit(result.status ?? 1);
