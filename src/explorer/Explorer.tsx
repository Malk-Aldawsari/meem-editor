// مستكشف الملفات: شجرة حقيقية لمجلد المشروع بسلوك VS Code. المنطق الخالص في tree.ts، والعمليات على القرص في
// الخلفية (tree.rs) التي تتحقق من كل مسار. المجلدات تُحمَّل عند فتحها، والصفوف تُرسم بنافذة تمرير (لا يُرسم
// إلا ما يُرى)، والقرص يُراقب: ما يتغير من خارج المحرر يظهر دون تحديث يدوي.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Modal } from "../components/Modal";
import {
  Entry, Row, baseOf, flatten, iconKind, isWithin, joinPath, moveProblem, navigate, parentOf, rangeBetween, remapPath,
  sortEntries, stemLength, topLevel, validateName, windowOf,
} from "./tree";
import "./explorer.css";
import meemLogo from "../assets/meem-logo.svg";

const ROW = 24;
const INDENT = 14;
const DRAFT = "\u0000draft";

export interface ExplorerHandle {
  /** يفتح آباء المسار ويحدده ويمرّر إليه. */
  reveal: (path: string) => Promise<void>;
  /** يبدأ إنشاء ملف أو مجلد داخل الشجرة (في مجلد العنصر المحدد، أو الجذر). */
  create: (kind: "file" | "dir") => void;
  refresh: () => Promise<void>;
  rows: () => Row[];
}

interface ExplorerProps {
  projectDir: string | null;
  sourceExt: string;
  /** حالة الشجرة المحفوظة لهذا المشروع (تُقرأ عند فتحه). */
  initial: { expanded: string[]; showHidden: boolean };
  /** الملف المعروض في المحرر، والملفات المفتوحة التي فيها تعديلات غير محفوظة، والملف الرئيسي للمشروع. */
  active: string | null;
  dirty: Set<string>;
  mainFile: string | null;
  onOpen: (path: string, pinned: boolean) => void;
  /** بعد نجاح إعادة تسمية أو نقل على القرص. */
  onRenamed: (from: string, to: string) => void;
  onRemoved: (paths: string[]) => void;
  onRun: (path: string) => void;
  onSetMain: (path: string | null) => void;
  onPersist: (patch: { expanded?: string[]; show_hidden?: boolean }) => void;
  /** مجلدات تغيّر محتواها على القرص. */
  onDiskChange: (dirs: string[]) => void;
  onError: (message: string) => void;
}

type Edit = { type: "rename"; path: string } | { type: "new"; dir: string; kind: "file" | "dir" };
type Confirm =
  | { type: "delete"; paths: string[]; error?: string }
  | { type: "move"; paths: string[]; target: string };
interface Drag { paths: string[]; x: number; y: number; target: string | null; problem: string | null }
interface Found { items: { path: string; dir: boolean }[]; truncated: boolean }

// ------------------------------------------------------------------ الأيقونات

const ICONS: Record<string, React.ReactNode> = {
  folder: <path d="M1.5 3.5h4.2l1.4 1.6h7.4v8.4h-13z" fill="#c09553" />,
  "folder-open": <><path d="M1.5 3.5h4.2l1.4 1.6h7.4v2h-13z" fill="#a47c3f" /><path d="M2.6 7.1h12.6l-1.7 6.4h-12z" fill="#dcb67a" /></>,
  input: <><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#8fa3b5" /><path d="M5.5 9h5m-2-2 2 2-2 2" fill="none" stroke="#e2b93d" strokeWidth="1.2" /></>,
  text: <><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#8fa3b5" /><path d="M5.5 7h5M5.5 9.5h5M5.5 12h3" stroke="#8fa3b5" /></>,
  config: <><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#8fa3b5" /><circle cx="8" cy="9.5" r="1.8" fill="none" stroke="#c586c0" strokeWidth="1.2" /></>,
  code: <><path d="M3.5 1.5h6l3 3v10h-9z" fill="none" stroke="#8fa3b5" /><path d="M7 7.5 5.3 9.5 7 11.5M9 7.5l1.7 2-1.7 2" fill="none" stroke="#4fc1ff" strokeWidth="1.1" /></>,
  image: <><rect x="2.5" y="3" width="11" height="10" fill="none" stroke="#8fa3b5" /><path d="m3.5 11.5 3-3.2 2.2 2.2 1.6-1.4 2.2 2.4z" fill="#73c991" /></>,
  file: <path d="M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3" fill="none" stroke="#8fa3b5" />,
};
// ملف ميم (.me): شعار اللغة نفسه (src/assets/meem-logo.svg، وهو أيقونة نوع الملف text/x-meem في النظام أيضاً)
export const MeemIcon = ({ className = "tree-icon" }: { className?: string }) => (
  <img className={className} src={meemLogo} width="16" height="16" alt="" aria-hidden="true" data-icon="meem" />
);
const Icon = ({ kind }: { kind: string }) => kind === "meem" ? <MeemIcon /> : (
  <svg className="tree-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">{ICONS[kind] ?? ICONS.file}</svg>
);
const TOOL: Record<string, React.ReactNode> = {
  "new-file": <><path d="M3.5 1.5h5l3 3v3M8.5 1.5v3h3M3.5 1.5v12h4" /><path d="M11.5 9.5v5M9 12h5" /></>,
  "new-folder": <><path d="M8 12.5H1.5v-9h4l1.4 1.6h7.6V8" /><path d="M11.5 9.5v5M9 12h5" /></>,
  refresh: <><path d="M13 8a5 5 0 1 1-1.6-3.7" /><path d="M13.2 2v3h-3" /></>,
  collapse: <><path d="M2.5 4.5h9v9h-9z" /><path d="M4.5 2.5h9v9M5 9h4" /></>,
  hidden: <><path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4z" /><circle cx="8" cy="8" r="1.8" /></>,
};
const ToolIcon = ({ kind }: { kind: string }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">{TOOL[kind]}</svg>
);
const Chevron = () => <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>;

// ------------------------------------------------------------------ حقل التسمية داخل الشجرة

interface NameInputProps {
  initial: string;
  /** المدى المحدَّد عند الظهور. */
  select: [number, number];
  check: (value: string) => string | null;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

function NameInput({ initial, select, check, onCommit, onCancel }: NameInputProps) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const error = value === initial ? null : check(value);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.setSelectionRange(select[0], select[1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(value);
    else onCancel();
  };
  return (
    <span className="tree-edit">
      <input
        ref={ref} className={`tree-input ${error ? "invalid" : ""}`} dir="auto" value={value} spellCheck={false}
        data-testid="tree-input" aria-invalid={Boolean(error)}
        onChange={(e) => setValue(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            if (value === initial) finish(false);
            else if (!error) finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
          }
        }}
        // الخروج من الحقل يثبّت الاسم الصالح ويلغي غيره (كما في VS Code)
        onBlur={() => finish(value !== initial && !error)}
      />
      {error && <span className="tree-input-error" role="alert" data-testid="tree-input-error">{error}</span>}
    </span>
  );
}

// ------------------------------------------------------------------ القائمة السياقية

interface MenuItem { id: string; label: string; hint?: string; disabled?: boolean; run: () => void }

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: (MenuItem | null)[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setAt({ left: Math.max(4, Math.min(x, window.innerWidth - box.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)) });
  }, [x, y]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="tree-menu" role="menu" style={at} data-testid="tree-menu" onContextMenu={(e) => e.preventDefault()}>
      {items.map((item, i) => item === null
        ? <div key={i} className="tree-menu-line" />
        : (
          <button
            key={item.id} className="tree-menu-item" role="menuitem" disabled={item.disabled} data-testid={`menu-${item.id}`}
            onClick={() => { onClose(); item.run(); }}
          >
            <span>{item.label}</span>
            {item.hint && <kbd dir="ltr">{item.hint}</kbd>}
          </button>
        ))}
    </div>
  );
}

// ------------------------------------------------------------------ المستكشف

export const Explorer = forwardRef<ExplorerHandle, ExplorerProps>((props, handle) => {
  const { projectDir, sourceExt, active, dirty, mainFile } = props;
  const [children, setChildren] = useState<Map<string, Entry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string | null } | null>(null);
  const [clip, setClip] = useState<{ mode: "cut" | "copy"; paths: string[] } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [view, setView] = useState({ top: 0, height: 400 });
  const [rtl, setRtl] = useState(true);

  const listRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const generation = useRef(0);
  const pendingScroll = useRef<string | null>(null);
  const persistReady = useRef(false);
  const press = useRef<{ path: string; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const hover = useRef<{ path: string; timer: number } | null>(null);
  const live = useRef({ children, expanded, selected, showHidden, drag, props });
  live.current = { children, expanded, selected, showHidden, drag, props };

  const fail = (err: unknown) => live.current.props.onError(typeof err === "string" ? err : String((err as Error)?.message ?? err));

  // ---------------------------------------------------------- التحميل

  const load = useCallback(async (dir: string): Promise<boolean> => {
    const mine = generation.current;
    try {
      const entries = sortEntries(await invoke<Entry[]>("tree_list", { dir, hidden: live.current.showHidden }));
      if (mine !== generation.current) return false;
      setChildren((prev) => new Map(prev).set(dir, entries));
      return true;
    } catch (err) {
      if (mine !== generation.current) return false;
      // مجلد اختفى (حُذف أو نُقل من خارج المحرر): يخرج من الشجرة
      if (dir === "") fail(err);
      setChildren((prev) => { const next = new Map(prev); next.delete(dir); return next; });
      setExpanded((prev) => { if (!prev.has(dir)) return prev; const next = new Set(prev); next.delete(dir); return next; });
      return false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadAll = useCallback(async (dirs: Iterable<string>) => {
    await Promise.all(["", ...dirs].map(load));
  }, [load]);

  const refresh = useCallback(() => loadAll(live.current.expanded), [loadAll]);

  // فتح مشروع: حالة الشجرة المحفوظة له، ثم تحميل الجذر وما كان مفتوحاً
  useEffect(() => {
    generation.current++;
    persistReady.current = false;
    const open = new Set(projectDir ? props.initial.expanded : []);
    live.current.showHidden = projectDir ? props.initial.showHidden : false;
    setChildren(new Map());
    setExpanded(open);
    setShowHidden(live.current.showHidden);
    setSelected(new Set());
    setFocus(null);
    setEdit(null);
    setClip(null);
    setFilter("");
    anchor.current = null;
    if (projectDir) void loadAll(open).then(() => { persistReady.current = true; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectDir]);

  // المراقبة تتبع المجلدات المفتوحة؛ وحالة الشجرة تُحفظ للمشروع بعد أن تهدأ
  useEffect(() => {
    if (!projectDir) return;
    void invoke("tree_watch", { dirs: [...expanded] }).catch(() => undefined);
    if (!persistReady.current) return;
    const timer = window.setTimeout(() => live.current.props.onPersist({ expanded: [...expanded].sort(), show_hidden: showHidden }), 400);
    return () => window.clearTimeout(timer);
  }, [projectDir, expanded, showHidden]);

  useEffect(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    void listen<string[]>("tree-changed", (event) => {
      const dirs = event.payload;
      for (const dir of dirs) if (live.current.children.has(dir)) void load(dir);
      live.current.props.onDiskChange(dirs);
    }).then((un) => (disposed ? un() : (off = un)));
    return () => { disposed = true; off?.(); };
  }, [load]);

  // قياس مساحة القائمة واتجاه الواجهة
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => {
      setView((v) => (v.height === el.clientHeight && v.top === el.scrollTop ? v : { top: el.scrollTop, height: el.clientHeight }));
      setRtl(getComputedStyle(el).direction === "rtl");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [projectDir, filter]);

  // البحث السريع بالاسم في المشروع كله
  useEffect(() => {
    const query = filter.trim();
    if (!query || !projectDir) return setFound(null);
    const timer = window.setTimeout(() => {
      invoke<Found>("tree_find", { query, hidden: showHidden }).then(setFound).catch(fail);
    }, 150);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, showHidden, projectDir, children]);

  const rows = useMemo(
    () => flatten(children, expanded, loading, sourceExt, edit?.type === "new" ? edit : null),
    [children, expanded, loading, sourceExt, edit],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // بعد تغيّر الصفوف: التمرير إلى الصف المطلوب (تنقل بالمفاتيح، كشف ملف، عنصر جديد)
  useLayoutEffect(() => {
    const path = pendingScroll.current;
    const el = listRef.current;
    if (path === null || !el) return;
    const index = rows.findIndex((r) => r.path === path);
    if (index < 0) return;
    pendingScroll.current = null;
    if (index * ROW < el.scrollTop) el.scrollTop = index * ROW;
    else if ((index + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (index + 1) * ROW - el.clientHeight;
  }, [rows, focus]);

  // ---------------------------------------------------------- الفتح والطي

  const expand = useCallback(async (path: string) => {
    setExpanded((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
    live.current.expanded = new Set(live.current.expanded).add(path);
    setLoading((prev) => new Set(prev).add(path));
    await load(path);
    setLoading((prev) => { const next = new Set(prev); next.delete(path); return next; });
  }, [load]);

  const collapse = (path: string) => setExpanded((prev) => { const next = new Set(prev); next.delete(path); return next; });
  const toggle = (path: string) => (expanded.has(path) ? collapse(path) : void expand(path));

  const select = (path: string) => {
    setSelected(new Set([path]));
    setFocus(path);
    anchor.current = path;
    pendingScroll.current = path;
  };

  const reveal = useCallback(async (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!live.current.expanded.has(dir) || !live.current.children.has(dir)) await expand(dir);
    }
    setSelected(new Set([path]));
    setFocus(path);
    anchor.current = path;
    pendingScroll.current = path;
  }, [expand]);

  /** المجلد الذي يُنشأ فيه أو يُلصق: المجلد نفسه، أو مجلد الملف، أو الجذر. */
  const dirFor = (path: string | null) => {
    if (path === null) return "";
    const row = rowsRef.current.find((r) => r.path === path);
    return row?.dir ? path : parentOf(path);
  };

  const startCreate = async (kind: "file" | "dir", at: string | null = focus) => {
    if (!projectDir) return;
    const dir = dirFor(at);
    setFilter("");
    if (dir !== "" && !live.current.expanded.has(dir)) await expand(dir);
    pendingScroll.current = joinPath(dir, DRAFT);
    setEdit({ type: "new", dir, kind });
  };

  useImperativeHandle(handle, () => ({
    reveal, refresh, rows: () => rowsRef.current,
    create: (kind) => void startCreate(kind),
  }));

  // ---------------------------------------------------------- العمليات

  /** بعد نقل أو إعادة تسمية على القرص: المحرر يحدّث تبويباته، والشجرة مساراتها المفتوحة والمحددة. */
  const afterMove = async (pairs: [string, string][]) => {
    if (pairs.length === 0) return;
    const map = (path: string) => pairs.reduce((p, [from, to]) => remapPath(p, from, to), path);
    for (const [from, to] of pairs) props.onRenamed(from, to);
    const open = new Set([...live.current.expanded].map(map));
    live.current.expanded = open;
    setExpanded(open);
    setSelected(new Set(pairs.map(([, to]) => to)));
    setFocus(pairs[pairs.length - 1][1]);
    anchor.current = pairs[pairs.length - 1][1];
    pendingScroll.current = pairs[pairs.length - 1][1];
    setClip(null);
    await loadAll(open);
  };

  const commitEdit = async (value: string) => {
    const current = edit;
    setEdit(null);
    listRef.current?.focus();
    if (!current) return;
    try {
      if (current.type === "new") {
        const path = joinPath(current.dir, value);
        await invoke("tree_create", { path, dir: current.kind === "dir" });
        await load(current.dir);
        select(path);
        if (current.kind === "file") props.onOpen(path, true);
      } else {
        const to = joinPath(parentOf(current.path), value);
        if (to === current.path) return;
        await invoke("tree_rename", { from: current.path, to });
        await afterMove([[current.path, to]]);
      }
    } catch (err) {
      fail(err);
    }
  };

  const move = async (paths: string[], target: string) => {
    const pairs: [string, string][] = [];
    for (const from of topLevel(paths)) {
      if (parentOf(from) === target) continue;
      const to = joinPath(target, baseOf(from));
      try {
        await invoke("tree_rename", { from, to });
        pairs.push([from, to]);
      } catch (err) {
        fail(err);
      }
    }
    if (target !== "" && !live.current.expanded.has(target)) await expand(target);
    await afterMove(pairs);
  };

  const remove = async (paths: string[], permanent: boolean) => {
    try {
      await invoke(permanent ? "tree_delete" : "tree_trash", { paths });
      setConfirm(null);
      props.onRemoved(paths);
      setSelected(new Set());
      setFocus(null);
      await refresh();
      listRef.current?.focus();
    } catch (err) {
      setConfirm({ type: "delete", paths, error: typeof err === "string" ? err : String(err) });
    }
  };

  const paste = async (at: string | null) => {
    if (!clip) return;
    const dir = dirFor(at);
    if (clip.mode === "cut") {
      const problem = moveProblem(clip.paths, dir);
      if (problem) return fail(problem);
      return move(clip.paths, dir);
    }
    let last: string | null = null;
    for (const from of topLevel(clip.paths)) {
      try {
        last = await invoke<string>("tree_copy", { from, toDir: dir });
      } catch (err) {
        fail(err);
      }
    }
    if (dir !== "" && !live.current.expanded.has(dir)) await expand(dir);
    else await load(dir);
    if (last) select(last);
  };

  const duplicate = async (path: string) => {
    try {
      const copy = await invoke<string>("tree_copy", { from: path, toDir: parentOf(path) });
      await load(parentOf(path));
      select(copy);
    } catch (err) {
      fail(err);
    }
  };

  const chosen = (path: string | null) => (path !== null && selected.has(path) ? [...selected] : path !== null ? [path] : []);
  const askDelete = (paths: string[]) => { if (paths.length) setConfirm({ type: "delete", paths: topLevel(paths) }); };
  const copyText = (text: string) => void writeText(text).catch(fail);

  // ---------------------------------------------------------- الفأرة

  const clickRow = (e: React.MouseEvent, row: Row) => {
    e.stopPropagation();
    if (suppressClick.current || row.draft) return;
    listRef.current?.focus();
    if (e.shiftKey) {
      setSelected(new Set(rangeBetween(rows, anchor.current, row.path)));
      setFocus(row.path);
    } else if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => { const next = new Set(prev); if (!next.delete(row.path)) next.add(row.path); return next; });
      setFocus(row.path);
      anchor.current = row.path;
    } else {
      setSelected(new Set([row.path]));
      setFocus(row.path);
      anchor.current = row.path;
      if (row.dir) toggle(row.path);
      else props.onOpen(row.path, false);
    }
  };

  // السحب والإفلات بأحداث الفأرة: يبدأ بعد تحريك واضح، والهدف مجلد الصف الذي تحته المؤشر (أو الجذر)
  useEffect(() => {
    const stopHover = () => {
      if (hover.current) window.clearTimeout(hover.current.timer);
      hover.current = null;
    };
    const onMove = (e: MouseEvent) => {
      const start = press.current;
      if (!start) return;
      let current = live.current.drag;
      if (!current) {
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) return;
        const picked = live.current.selected.has(start.path) ? [...live.current.selected] : [start.path];
        if (!live.current.selected.has(start.path)) setSelected(new Set(picked));
        current = { paths: topLevel(picked), x: e.clientX, y: e.clientY, target: null, problem: null };
      }
      const under = document.elementFromPoint(e.clientX, e.clientY);
      const rowEl = under?.closest<HTMLElement>("[data-tree-path]");
      let target: string | null = null;
      if (rowEl) {
        const path = rowEl.dataset.treePath!;
        target = rowEl.dataset.treeDir === "1" ? path : parentOf(path);
        // الوقوف على مجلد مطوي يفتحه
        if (rowEl.dataset.treeDir === "1" && !live.current.expanded.has(path)) {
          if (hover.current?.path !== path) {
            stopHover();
            hover.current = { path, timer: window.setTimeout(() => void expand(path), 700) };
          }
        } else stopHover();
      } else {
        stopHover();
        if (under && listRef.current?.contains(under)) target = "";
      }
      const next = { ...current, x: e.clientX, y: e.clientY, target, problem: target === null ? null : moveProblem(current.paths, target) };
      live.current.drag = next;
      setDrag(next);
    };
    const onUp = () => {
      const current = live.current.drag;
      press.current = null;
      stopHover();
      if (!current) return;
      suppressClick.current = true;
      window.setTimeout(() => { suppressClick.current = false; }, 0);
      live.current.drag = null;
      setDrag(null);
      if (current.target !== null && !current.problem) setConfirm({ type: "move", paths: current.paths, target: current.target });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && live.current.drag) {
        press.current = null;
        stopHover();
        live.current.drag = null;
        setDrag(null);
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [expand]);

  // ---------------------------------------------------------- لوحة المفاتيح

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (edit || e.target !== listRef.current) return;
    const mod = e.ctrlKey || e.metaKey;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    const picked = selected.size ? [...selected] : focus ? [focus] : [];
    if (mod && !e.shiftKey && !e.altKey && (e.code === "KeyC" || e.code === "KeyX")) {
      if (picked.length) setClip({ mode: e.code === "KeyC" ? "copy" : "cut", paths: picked });
      return handled();
    }
    if (mod && !e.shiftKey && !e.altKey && e.code === "KeyV") {
      void paste(focus);
      return handled();
    }
    if (mod || e.altKey) return;
    switch (e.key) {
      case "F2":
        if (focus) setEdit({ type: "rename", path: focus });
        return handled();
      case "Delete":
        askDelete(picked);
        return handled();
      case "Escape":
        setClip(null);
        return;
      case "Enter": {
        const row = rows.find((r) => r.path === focus);
        if (row?.dir) toggle(row.path);
        else if (row) props.onOpen(row.path, true);
        return handled();
      }
      case " ": {
        const row = rows.find((r) => r.path === focus);
        if (row && !row.dir) props.onOpen(row.path, false);
        return handled();
      }
    }
    const action = navigate(rows, focus, e.key, rtl);
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) handled();
    if (!action) return;
    if (action.type === "expand") void expand(action.path);
    else if (action.type === "collapse") collapse(action.path);
    else {
      setFocus(action.path);
      pendingScroll.current = action.path;
      if (e.shiftKey) setSelected(new Set(rangeBetween(rows, anchor.current, action.path)));
      else {
        setSelected(new Set([action.path]));
        anchor.current = action.path;
      }
    }
  };

  // ---------------------------------------------------------- القائمة السياقية

  const menuItems = (path: string | null): (MenuItem | null)[] => {
    const row = path === null ? null : rows.find((r) => r.path === path) ?? null;
    const picked = chosen(path);
    const single = picked.length === 1 && row !== null;
    const source = row !== null && !row.dir && row.name.endsWith(sourceExt);
    const absolute = (p: string) => (p ? `${projectDir}/${p}` : projectDir ?? "");
    const items: (MenuItem | null)[] = [
      { id: "new-file", label: "New file", run: () => void startCreate("file", path) },
      { id: "new-folder", label: "New folder", run: () => void startCreate("dir", path) },
      null,
    ];
    if (row && !row.dir) items.push({ id: "open", label: "Open", hint: "Enter", disabled: !single, run: () => props.onOpen(row.path, true) });
    if (source) {
      items.push({ id: "run", label: "Run this file", disabled: !single, run: () => props.onRun(row!.path) });
      items.push(mainFile === row!.path
        ? { id: "unset-main", label: "Unset as the main file", run: () => props.onSetMain(null) }
        : { id: "set-main", label: "Set as the project's main file", disabled: !single, run: () => props.onSetMain(row!.path) });
    }
    if (row && !row.dir) items.push(null);
    items.push(
      { id: "cut", label: "Cut", hint: "Ctrl+X", disabled: !row, run: () => setClip({ mode: "cut", paths: picked }) },
      { id: "copy", label: "Copy", hint: "Ctrl+C", disabled: !row, run: () => setClip({ mode: "copy", paths: picked }) },
      { id: "paste", label: "Paste", hint: "Ctrl+V", disabled: !clip, run: () => void paste(path) },
      { id: "duplicate", label: "Duplicate", disabled: !single, run: () => void duplicate(row!.path) },
      null,
      { id: "copy-path", label: "Copy path", run: () => copyText(absolute(path ?? "")) },
      { id: "copy-relative", label: "Copy relative path", disabled: !row, run: () => copyText(path ?? "") },
      { id: "reveal", label: "Show in file manager", run: () => void invoke("tree_reveal", { path: path ?? "" }).catch(fail) },
      null,
      { id: "rename", label: "Rename", hint: "F2", disabled: !single, run: () => setEdit({ type: "rename", path: row!.path }) },
      { id: "delete", label: "Delete", hint: "Delete", disabled: !row, run: () => askDelete(picked) },
    );
    return items;
  };

  // ---------------------------------------------------------- العرض

  const siblings = (dir: string) => (children.get(dir) ?? []).map((e) => e.name);
  const [from, to] = windowOf(rows.length, view.top, view.height, ROW);
  const hasProject = Boolean(projectDir);
  const dropDir = drag && drag.target !== null && !drag.problem ? drag.target : null;

  const renderRow = (row: Row, index: number) => {
    const editing = row.draft !== undefined || (edit?.type === "rename" && edit.path === row.path);
    const pad = 6 + row.depth * INDENT;
    const classes = [
      "tree-row",
      selected.has(row.path) ? "selected" : "",
      focus === row.path ? "focused" : "",
      active === row.path ? "active" : "",
      clip?.mode === "cut" && clip.paths.some((p) => isWithin(row.path, p)) ? "cut" : "",
      dropDir !== null && (row.path === dropDir || (dropDir !== "" && isWithin(row.path, dropDir))) ? "drop" : "",
    ].filter(Boolean).join(" ");
    return (
      <div
        key={row.path} className={classes} role="treeitem" aria-level={row.depth + 1} aria-selected={selected.has(row.path)}
        aria-expanded={row.dir ? row.expanded : undefined}
        style={{ top: index * ROW, height: ROW, paddingInlineStart: pad }}
        data-tree-path={row.draft ? undefined : row.path} data-tree-dir={row.dir ? "1" : "0"}
        data-testid={row.draft ? "tree-draft" : `${row.dir ? "dir" : "file"}-${row.path}`}
        title={editing ? undefined : row.path}
        onMouseDown={(e) => { if (e.button === 0 && !editing) press.current = { path: row.path, x: e.clientX, y: e.clientY }; }}
        onClick={(e) => clickRow(e, row)}
        onDoubleClick={(e) => { e.stopPropagation(); if (!row.dir && !row.draft) props.onOpen(row.path, true); }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (row.draft) return;
          if (!selected.has(row.path)) { setSelected(new Set([row.path])); anchor.current = row.path; }
          setFocus(row.path);
          setMenu({ x: e.clientX, y: e.clientY, path: row.path });
        }}
      >
        {Array.from({ length: row.depth }, (_, d) => <span key={d} className="tree-guide" style={{ insetInlineStart: 6 + d * INDENT + 6 }} />)}
        <span className={`tree-chevron ${row.expanded ? "open" : ""}`}>{row.dir && !row.draft && <Chevron />}</span>
        <Icon kind={iconKind(row.draft === "file" ? sourceExt : row.name, row.dir, row.expanded, sourceExt)} />
        {editing ? (
          <NameInput
            initial={row.draft === "file" ? sourceExt : row.draft ? "" : row.name}
            select={row.draft ? [0, 0] : [0, stemLength(row.name)]}
            check={(value) => (row.draft === "file" && value.trim() === sourceExt
              ? "Type a name before the extension"
              : validateName(value, siblings(row.draft ? (edit as { dir: string }).dir : parentOf(row.path)), row.draft ? undefined : row.name))}
            onCommit={(value) => void commitEdit(value)}
            onCancel={() => { setEdit(null); listRef.current?.focus(); }}
          />
        ) : (
          <>
            <span className="tree-name">
              {dirty.has(row.path) && <span className="dirty-dot" title="Unsaved changes">● </span>}
              <bdi>{row.name}</bdi>
            </span>
            {row.loading && <span className="tree-badge">…</span>}
            {row.link && <span className="tree-badge" title="Symbolic link">↗</span>}
            {mainFile === row.path && <span className="tree-main" title="The project's main file: the Run button runs it" data-testid="tree-main">▶ main</span>}
            {row.hasInput && <span className="tree-badge" title="Has a saved input file (.in)">⌨</span>}
          </>
        )}
      </div>
    );
  };

  const dirtyIn = confirm?.type === "delete" ? [...dirty].filter((d) => confirm.paths.some((p) => isWithin(d, p))) : [];

  return (
    <div className="sidebar explorer" data-testid="explorer">
      <div className="sidebar-header">
        <span className="explorer-title" title={projectDir ?? undefined}><bdi>{projectDir ? baseOf(projectDir.replace(/\/+$/, "")) : "Explorer"}</bdi></span>
        <div className="explorer-tools">
          <button className="tool-btn" disabled={!hasProject} title="New file" data-testid="tree-new-file" onClick={() => void startCreate("file")}><ToolIcon kind="new-file" /></button>
          <button className="tool-btn" disabled={!hasProject} title="New folder" data-testid="tree-new-folder" onClick={() => void startCreate("dir")}><ToolIcon kind="new-folder" /></button>
          <button className="tool-btn" disabled={!hasProject} title="Refresh" data-testid="tree-refresh" onClick={() => void refresh()}><ToolIcon kind="refresh" /></button>
          <button className="tool-btn" disabled={!hasProject} title="Collapse all" data-testid="tree-collapse" onClick={() => setExpanded(new Set())}><ToolIcon kind="collapse" /></button>
          <button
            className={`tool-btn ${showHidden ? "on" : ""}`} disabled={!hasProject} aria-pressed={showHidden} data-testid="tree-hidden"
            title={showHidden ? "Hide hidden files" : "Show hidden files"}
            onClick={() => { live.current.showHidden = !showHidden; setShowHidden(!showHidden); void refresh(); }}
          ><ToolIcon kind="hidden" /></button>
        </div>
      </div>
      {hasProject && (
        <div className="explorer-filter">
          <input
            className="field-input" dir="auto" value={filter} placeholder="Search by file name…" data-testid="tree-filter" spellCheck={false}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setFilter(""); }}
          />
          {filter && <button className="tool-btn" title="Clear search" onClick={() => setFilter("")}>✕</button>}
        </div>
      )}

      {filter.trim() ? (
        <div className="tree-list" data-testid="tree-found">
          {found?.items.map((item) => (
            <div
              key={item.path} className={`tree-row found ${active === item.path ? "active" : ""}`} style={{ position: "static", height: ROW, paddingInlineStart: 8 }}
              data-testid={`found-${item.path}`} title={item.path}
              onClick={() => (item.dir ? (setFilter(""), void reveal(item.path)) : props.onOpen(item.path, false))}
              onDoubleClick={() => { if (!item.dir) props.onOpen(item.path, true); }}
            >
              <Icon kind={iconKind(baseOf(item.path), item.dir, false, sourceExt)} />
              <span className="tree-name"><bdi>{baseOf(item.path)}</bdi></span>
              {parentOf(item.path) && <span className="tree-where"><bdi>{parentOf(item.path)}</bdi></span>}
            </div>
          ))}
          {found && found.items.length === 0 && <div className="sidebar-empty">No item matches the search</div>}
          {found?.truncated && <div className="sidebar-empty">More results than shown; narrow the search</div>}
        </div>
      ) : (
        <div
          ref={listRef} className={`tree-list ${rtl ? "tree-rtl" : ""} ${dropDir === "" ? "drop-root" : ""}`} role="tree" tabIndex={0} data-testid="file-tree"
          onScroll={(e) => { const top = e.currentTarget.scrollTop; setView((v) => (v.top === top ? v : { ...v, top })); }}
          onKeyDown={onKeyDown}
          onClick={() => { if (!suppressClick.current) { setSelected(new Set()); setFocus(null); } }}
          onContextMenu={(e) => { e.preventDefault(); if (hasProject) setMenu({ x: e.clientX, y: e.clientY, path: null }); }}
        >
          <div className="tree-space" style={{ height: rows.length * ROW }}>
            {rows.slice(from, to).map((row, i) => renderRow(row, from + i))}
          </div>
          {rows.length === 0 && (
            <div className="sidebar-empty">
              {!hasProject ? "Open a project folder to start (📂 Open folder)" : children.has("") ? "The folder is empty; create a file to start" : "…"}
            </div>
          )}
        </div>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.path)} onClose={() => setMenu(null)} />}

      {drag && (
        <div className={`tree-drag ${drag.problem || drag.target === null ? "bad" : ""}`} style={{ left: drag.x + 12, top: drag.y + 12 }} data-testid="tree-drag">
          <bdi>{drag.paths.length === 1 ? baseOf(drag.paths[0]) : `${drag.paths.length} items`}</bdi>
          {drag.problem && <span> — {drag.problem}</span>}
        </div>
      )}

      {confirm?.type === "move" && (
        <Modal
          title="Move" testId="move-modal" onCancel={() => setConfirm(null)}
          actions={[
            { label: "Move", kind: "primary", testId: "move-confirm", onClick: () => { const c = confirm; setConfirm(null); void move(c.paths, c.target); } },
            { label: "Cancel", onClick: () => setConfirm(null) },
          ]}
        >
          <p>
            Move {confirm.paths.length === 1 ? <>"<bdi>{baseOf(confirm.paths[0])}</bdi>"</> : `${confirm.paths.length} items`} to{" "}
            {confirm.target ? <>the folder "<bdi>{confirm.target}</bdi>"</> : "the project root"}?
          </p>
        </Modal>
      )}

      {confirm?.type === "delete" && (
        <Modal
          title="Delete" testId="delete-modal" onCancel={() => setConfirm(null)}
          actions={[
            confirm.error
              ? { label: "Delete permanently", kind: "danger", testId: "delete-permanent", onClick: () => void remove(confirm.paths, true) }
              : { label: "Move to trash", kind: "danger", testId: "delete-confirm", onClick: () => void remove(confirm.paths, false) },
            { label: "Cancel", testId: "delete-cancel", onClick: () => setConfirm(null) },
          ]}
        >
          <p>{confirm.paths.length === 1 ? "Delete this item?" : `Delete these items (${confirm.paths.length})?`}</p>
          <ul className="delete-list">
            {confirm.paths.slice(0, 8).map((p) => <li key={p}><bdi>{p}</bdi></li>)}
            {confirm.paths.length > 8 && <li>… and {confirm.paths.length - 8} more</li>}
          </ul>
          {dirtyIn.length > 0 && (
            <p className="field-error" data-testid="delete-dirty">
              These include open files with unsaved changes that will be lost: {dirtyIn.map((d, i) => <span key={d}>{i > 0 && ", "}<bdi>{d}</bdi></span>)}
            </p>
          )}
          {confirm.error
            ? <p className="field-error" data-testid="delete-error">{confirm.error}. You can delete permanently (it cannot be recovered).</p>
            : <p className="field-hint">Moved to the system trash, where they can be restored.</p>}
        </Modal>
      )}
    </div>
  );
});
