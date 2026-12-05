// منطق شجرة الملفات بلا واجهة (يُختبر وحده): الترتيب، تسطيح الشجرة إلى صفوف، التحقق من الأسماء،
// التحديد المتعدد، التنقل بالمفاتيح حسب اتجاه الواجهة، وتحويل المسارات عند إعادة التسمية والنقل.

export interface Entry { name: string; dir: boolean; link: boolean }

export interface Row {
  path: string;
  name: string;
  depth: number;
  dir: boolean;
  link: boolean;
  expanded: boolean;
  loading: boolean;
  /** ملف مصدري بجانبه ملف إدخال محفوظ (اسم.in). */
  hasInput: boolean;
  /** صف الإدخال لعنصر جديد (لا عنصر على القرص بعد). */
  draft?: "file" | "dir";
}

export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
/** هل path هو dir نفسه أو داخله؟ */
export const isWithin = (path: string, dir: string) => dir === "" || path === dir || path.startsWith(`${dir}/`);
/** المسار بعد أن صار from هو to (إعادة تسمية أو نقل): ما ليس داخل from يبقى كما هو. */
export const remapPath = (path: string, from: string, to: string) =>
  path === from ? to : path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
/** المسارات بلا ما هو داخل مسار آخر منها. */
export const topLevel = (paths: string[]) => paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(`${q}/`)));

// ترتيب عربي: الهمزات والتشكيل لا تفرّق، والأرقام بقيمتها («2_س» قبل «10_س»)
const collator = new Intl.Collator("ar", { numeric: true, sensitivity: "base" });
export const compareNames = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
/** المجلدات أولاً، ثم بالاسم. */
export const sortEntries = (entries: Entry[]) =>
  [...entries].sort((a, b) => (a.dir === b.dir ? compareNames(a.name, b.name) : a.dir ? -1 : 1));

export interface Draft { dir: string; kind: "file" | "dir" }

/** الصفوف المرئية بترتيبها: الجذر ثم ما تحت كل مجلد مفتوح. صف العنصر الجديد أول ما في مجلده. */
export function flatten(
  children: Map<string, Entry[]>, expanded: Set<string>, loading: Set<string>, sourceExt: string, draft?: Draft | null,
): Row[] {
  const rows: Row[] = [];
  const walk = (dir: string, depth: number) => {
    if (draft && draft.dir === dir) {
      rows.push({ path: joinPath(dir, "\u0000draft"), name: "", depth, dir: draft.kind === "dir", link: false, expanded: false, loading: false, hasInput: false, draft: draft.kind });
    }
    const entries = children.get(dir);
    if (!entries) return;
    const names = new Set(entries.map((e) => e.name));
    for (const entry of entries) {
      const path = joinPath(dir, entry.name);
      const open = entry.dir && expanded.has(path);
      rows.push({
        path, name: entry.name, depth, dir: entry.dir, link: entry.link, expanded: open,
        loading: entry.dir && loading.has(path),
        hasInput: !entry.dir && entry.name.endsWith(sourceExt) && names.has(`${entry.name.slice(0, -sourceExt.length)}.in`),
      });
      if (open) walk(path, depth + 1);
    }
  };
  walk("", 0);
  return rows;
}

/** يطابق قواعد الخلفية (tree.rs: check_entry_name)، ويمنع التعارض مع اسم موجود في المجلد نفسه. */
export function validateName(name: string, siblings: string[], current?: string): string | null {
  if (name.trim() === "") return "Type a name";
  if (name === "." || name === "..") return "The names '.' and '..' are reserved";
  if (name !== name.trim()) return "A name cannot start or end with a space";
  if (name.startsWith("-")) return "A name cannot start with '-' (it would read as a command-line option)";
  if (name.endsWith(".")) return "A name cannot end with a dot";
  const bad = /[/\\:*?"<>|]/.exec(name);
  if (bad) return `The character '${bad[0]}' is not allowed in names`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return "The name has a control character, which is not allowed";
  if (new TextEncoder().encode(name).length > 255) return "The name is too long (the limit is 255 bytes)";
  const same = (a: string, b: string) => a.normalize("NFC") === b.normalize("NFC");
  if (!(current !== undefined && same(name, current)) && siblings.some((s) => same(s, name))) {
    return `This folder already has an item named "${name}"`;
  }
  return null;
}

/** لماذا لا تُنقل paths إلى المجلد target (أو null إن جاز النقل). */
export function moveProblem(paths: string[], target: string): string | null {
  const moving = topLevel(paths);
  if (moving.length === 0) return "Nothing to move";
  for (const path of moving) {
    if (target === path || target.startsWith(`${path}/`)) return "A folder cannot be moved into itself";
  }
  if (moving.every((p) => parentOf(p) === target)) return "The items are already in this folder";
  return null;
}

/** المسارات بين anchor و target (شاملة) بترتيب الصفوف: تحديد Shift. */
export function rangeBetween(rows: Row[], anchor: string | null, target: string): string[] {
  const b = rows.findIndex((r) => r.path === target);
  if (b < 0) return [];
  const found = anchor === null ? -1 : rows.findIndex((r) => r.path === anchor);
  const a = found < 0 ? b : found;
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1).filter((r) => !r.draft).map((r) => r.path);
}

export type NavAction =
  | { type: "focus"; path: string }
  | { type: "expand"; path: string }
  | { type: "collapse"; path: string }
  | null;

/**
 * التنقل بالأسهم. السهم الذي يشير «إلى الداخل» يفتح المجلد (ثم ينزل لأول ما فيه)، والمعاكس يطويه (ثم يصعد
 * لأبيه). في واجهة يمين-يسار «الداخل» هو السهم الأيسر، وفي يسار-يمين السهم الأيمن.
 */
export function navigate(rows: Row[], focus: string | null, key: string, rtl: boolean): NavAction {
  const list = rows.filter((r) => !r.draft);
  if (list.length === 0) return null;
  const at = focus === null ? -1 : list.findIndex((r) => r.path === focus);
  const row = at >= 0 ? list[at] : null;
  const inward = rtl ? "ArrowLeft" : "ArrowRight";
  const outward = rtl ? "ArrowRight" : "ArrowLeft";
  switch (key) {
    case "ArrowDown": return { type: "focus", path: list[Math.min(list.length - 1, at + 1)].path };
    case "ArrowUp": return { type: "focus", path: list[Math.max(0, at < 0 ? 0 : at - 1)].path };
    case "Home": return { type: "focus", path: list[0].path };
    case "End": return { type: "focus", path: list[list.length - 1].path };
    case inward:
      if (!row?.dir) return null;
      if (!row.expanded) return { type: "expand", path: row.path };
      return list[at + 1] && parentOf(list[at + 1].path) === row.path ? { type: "focus", path: list[at + 1].path } : null;
    case outward: {
      if (!row) return null;
      if (row.dir && row.expanded) return { type: "collapse", path: row.path };
      const parent = parentOf(row.path);
      return parent ? { type: "focus", path: parent } : null;
    }
    default: return null;
  }
}

/** نوع أيقونة العنصر. */
export function iconKind(name: string, dir: boolean, expanded: boolean, sourceExt: string): string {
  if (dir) return expanded ? "folder-open" : "folder";
  if (name.endsWith(sourceExt)) return "meem";
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ext === "in") return "input";
  if (["md", "txt", "rst", "log", "out"].includes(ext)) return "text";
  if (["json", "toml", "yaml", "yml", "ini", "cfg", "conf", "lock"].includes(ext)) return "config";
  if (["py", "c", "h", "cpp", "rs", "js", "ts", "tsx", "jsx", "sh", "ll", "s", "java", "go", "html", "css"].includes(ext)) return "code";
  if (["png", "jpg", "jpeg", "gif", "svg", "webp", "ico", "bmp"].includes(ext)) return "image";
  return "file";
}

/** المدى المحدَّد مسبقاً عند إعادة التسمية: الاسم دون امتداده. */
export const stemLength = (name: string) => (name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length);

/** نافذة الصفوف المرسومة من قائمة طويلة (التمرير الافتراضي): [from, to). */
export function windowOf(count: number, scrollTop: number, height: number, rowHeight: number, extra = 8): [number, number] {
  const from = Math.max(0, Math.floor(scrollTop / rowHeight) - extra);
  const to = Math.min(count, Math.ceil((scrollTop + height) / rowHeight) + extra);
  return [from, Math.max(from, to)];
}

// ------------------------------------------------------------------ تبويبات المحرر

export interface TabsState { tabs: string[]; preview: string | null }

/**
 * فتح ملف في التبويبات. المعاينة (نقرة واحدة) تبويب واحد مائل يحلّ محله ما يُعاين بعده، ما لم يكن فيه تعديل
 * غير محفوظ. الفتح المثبَّت (نقر مزدوج، Enter) يضيف تبويباً دائماً أو يثبّت تبويب المعاينة.
 * replaced: تبويب المعاينة الذي أُغلق ليحلّ الجديد محله.
 */
export function openTab(state: TabsState, name: string, pinned: boolean, isDirty: (name: string) => boolean): TabsState & { replaced: string | null } {
  const { tabs, preview } = state;
  if (tabs.includes(name)) {
    return { tabs, preview: pinned && preview === name ? null : preview, replaced: null };
  }
  const old = preview !== null && tabs.includes(preview) && !isDirty(preview) ? preview : null;
  if (!pinned && old !== null) {
    return { tabs: tabs.map((t) => (t === old ? name : t)), preview: name, replaced: old };
  }
  // معاينة سابقة فيها تعديلات تبقى تبويباً مثبّتاً
  return { tabs: [...tabs, name], preview: pinned ? (old === null ? null : preview) : name, replaced: null };
}

/** إغلاق تبويب: التبويب الذي يصير معروضاً بعده (المجاور) إن كان هو المعروض. */
export function closeTab(state: TabsState, name: string, active: string | null): TabsState & { active: string | null } {
  const at = state.tabs.indexOf(name);
  if (at < 0) return { ...state, active };
  const tabs = state.tabs.filter((t) => t !== name);
  const next = active === name ? tabs[Math.min(at, tabs.length - 1)] ?? null : active;
  return { tabs, preview: state.preview === name ? null : state.preview, active: next };
}
