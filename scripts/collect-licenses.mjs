// يجمع رخص مكوّنات المحرر نفسه لنافذة «حول»: حزم npm التي تدخل الواجهة (اعتماديات الإنتاج وما تعتمد عليه)،
// وحزم Rust التي تدخل المنفِّذ (cargo metadata لمنصة البناء، بلا اعتماديات البناء والتطوير)، والخطوط المضمَّنة
// (src/fonts/، بنص رخصتها بجوارها). لكل مكوّن: اسمه،
// إصداره، رخصته، ونص ملف رخصته كما في حزمته. النصوص المتطابقة تُخزَّن مرة واحدة.
// الناتج: public/third-party-licenses.json (خارج git؛ يُولَّد قبل dev و build).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const texts = {};
const LICENSE_FILE = /^(licen[sc]e|copying|notice|unlicense)([-._].*)?$/i;

/** نصوص ملفات الرخصة في مجلد حزمة (مفاتيحها في texts). */
function licenseTexts(dir) {
  let names = [];
  try { names = readdirSync(dir).filter((n) => LICENSE_FILE.test(n)).sort(); } catch { return []; }
  const keys = [];
  for (const name of names.slice(0, 4)) {
    let text;
    try { text = readFileSync(join(dir, name), "utf-8"); } catch { continue; }
    if (text.length > 200_000) text = `${text.slice(0, 200_000)}\n[...]`;
    const key = createHash("sha1").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);
    texts[key] ??= text;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

// ---------------------------------------------------------------- npm
function npmComponents() {
  const out = new Map();
  const seen = new Set();
  const visit = (name, from) => {
    // أقرب node_modules يحوي الحزمة (كما يحلّها Node)
    let dir = from;
    let found = null;
    for (;;) {
      const candidate = join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) { found = candidate; break; }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    if (!found || seen.has(found)) return;
    seen.add(found);
    const pkg = JSON.parse(readFileSync(join(found, "package.json"), "utf-8"));
    const license = typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? (pkg.licenses ?? []).map((l) => l.type).join(" OR ") ?? "";
    out.set(`${pkg.name}@${pkg.version}`, {
      name: pkg.name, version: pkg.version, license: license || "not stated", kind: "npm",
      url: typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? "",
      texts: licenseTexts(found),
    });
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) visit(dep, found);
  };
  const mine = JSON.parse(readFileSync(join(root, "package.json"), "utf-8"));
  for (const dep of Object.keys(mine.dependencies ?? {})) visit(dep, root);
  return [...out.values()];
}

// ---------------------------------------------------------------- Rust
function rustComponents() {
  const host = /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf-8" }))?.[1];
  const meta = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", ...(host ? ["--filter-platform", host] : [])], {
    cwd: join(root, "src-tauri"), encoding: "utf-8", maxBuffer: 256 * 1024 * 1024,
  }));
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  // ما يدخل المنفِّذ: الاعتماديات العادية من الجذر (لا build ولا dev)
  const used = new Set();
  const walk = (id) => {
    if (used.has(id)) return;
    used.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) walk(dep.pkg);
    }
  };
  walk(meta.resolve.root);
  used.delete(meta.resolve.root);
  return [...used].map((id) => packages.get(id)).map((p) => ({
    name: p.name, version: p.version, license: p.license ?? (p.license_file ? `file: ${p.license_file}` : "not stated"), kind: "rust",
    url: p.repository ?? p.homepage ?? "", texts: licenseTexts(dirname(p.manifest_path)),
  }));
}

// ---------------------------------------------------------------- الخطوط المضمَّنة في الواجهة (لا تُطلب من الشبكة)
function fontComponents() {
  const text = (file) => {
    const body = readFileSync(join(root, "src", "fonts", file), "utf-8");
    const key = createHash("sha1").update(body.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);
    texts[key] ??= body;
    return key;
  };
  return [{
    name: "Cairo (font)", version: "2.051", license: "OFL-1.1", kind: "font",
    url: "https://github.com/Gue3bara/Cairo", texts: [text("Cairo-OFL.txt")],
  }];
}

const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
const components = [...fontComponents(), ...npmComponents().sort(byName), ...rustComponents().sort(byName)];
const used = new Set(components.flatMap((c) => c.texts));
for (const key of Object.keys(texts)) if (!used.has(key)) delete texts[key];
const target = join(root, "public", "third-party-licenses.json");
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, JSON.stringify({ generated: new Date().toISOString().slice(0, 10), components, texts }));
const count = (kind) => components.filter((c) => c.kind === kind).length;
const missing = components.filter((c) => c.texts.length === 0).length;
console.log(`component licenses: fonts ${count("font")}, npm ${count("npm")}, Rust ${count("rust")}, distinct texts ${Object.keys(texts).length}, without a license file in the package ${missing} → ${target}`);
