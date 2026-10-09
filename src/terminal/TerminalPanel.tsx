// لوحة الطرفية أسفل المحرر: تبويبات (جديد، إغلاق، إعادة تسمية)، بحث في السجل، تكبير الخط وتصغيره.
// كل تبويب PTY يشغّل صدفة المستخدم في مجلد المشروع. اللوحة تعرض التبويب النشط فقط؛ البقية تعمل في الخلفية.
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LinkHandler, ScreenModel, ShellMode, Snapshot, TerminalView, focusTerminal, inputLog } from "./TerminalView";
import "./terminal.css";

/** سلسلة الخطوط الافتراضية: ثابتة العرض وفيها حروف عربية بعرض الخلية، بترتيب التوفر على لينكس ثم ويندوز وماك. */
export const DEFAULT_TERMINAL_FONT = '"DejaVu Sans Mono", "Kawkab Mono", "Courier New", "Noto Sans Mono", monospace';
export const DEFAULT_TERMINAL_FONT_SIZE = 14;

interface Tab {
  key: number;
  /** رقم الطرفية في الخلفية؛ null حتى تُفتح. */
  id: number | null;
  name: string;
  renamed: boolean;
  /** undefined = تعمل؛ وإلا رمز خروج الصدفة (null إن لم يُعرف). */
  exit?: number | null;
}

export interface TerminalPanelHandle {
  /**
   * يكتب سطر أمر وينفّذه: في الطرفية النشطة إن كانت عند سطر الصدفة، وإلا في تبويب باسم tabName
   * (يُفتح إن لم يوجد). يرجع رقم الطرفية التي نُفّذ فيها.
   */
  runCommand: (command: string, tabName: string) => Promise<number>;
  /** يرسل بايتات إلى طرفية (Ctrl+C للإيقاف). */
  write: (id: number, data: string) => void;
  focus: () => void;
}

interface Props {
  projectDir: string | null;
  fontFamily: string | null;
  fontSize: number;
  extension: string;
  onLink: LinkHandler;
  /** اللوحة معروضة الآن؟ (المخفية لا تقيس حجمها.) */
  visible: boolean;
  /** ارتفاع اللوحة بالبكسل؛ يُتجاهل حين maximized (تأخذ كل المساحة). */
  height: number;
  maximized: boolean;
  onToggleMaximize: () => void;
  onHide: () => void;
  /**
   * جهة واجهة اللوحة (التبويبات والأزرار): "rtl" تبدأ من اليمين. مفصولة عن اتجاه محتوى الطرفية نفسه
   * (shellMode في TerminalView)، فيُبدَّل كلٌّ منهما بلا إعادة بناء للآخر.
   */
  side: "rtl" | "ltr";
}

let nextKey = 1;

export const TerminalPanel = forwardRef<TerminalPanelHandle, Props>(
  ({ projectDir, fontFamily, fontSize, extension, onLink, visible, height, maximized, onToggleMaximize, onHide, side }, ref) => {
    const [tabs, setTabs] = useState<Tab[]>([]);
    const [activeKey, setActiveKey] = useState<number | null>(null);
    const [, setVersion] = useState(0);
    const [zoom, setZoom] = useState(0);
    const [searchOpen, setSearchOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<{ total: number; current: number } | null>(null);
    const [renaming, setRenaming] = useState<number | null>(null);
    const [fontFits, setFontFits] = useState(true);
    /** تجربة: اتجاه عرض أسطر الصدفة، يُبدَّل من الشريط ليُقارَن بالعين. */
    const [shellMode, setShellMode] = useState<ShellMode>("ltr");

    const screens = useRef(new Map<number, ScreenModel>());
    const size = useRef({ cols: 80, rows: 24 });
    const tabsRef = useRef(tabs);
    tabsRef.current = tabs;
    const activeRef = useRef(activeKey);
    activeRef.current = activeKey;
    const opening = useRef(new Map<number, Promise<number>>());

    const active = tabs.find((t) => t.key === activeKey) ?? null;
    const family = fontFamily?.trim() || DEFAULT_TERMINAL_FONT;
    const pixels = Math.min(40, Math.max(8, (fontSize || DEFAULT_TERMINAL_FONT_SIZE) + zoom));

    /** يشغّل الصدفة لتبويب (مرة واحدة)، ويرجع رقم طرفيته. */
    const start = useCallback((key: number): Promise<number> => {
      const pending = opening.current.get(key);
      if (pending) return pending;
      const opened = invoke<number>("term_open", { cols: size.current.cols, rows: size.current.rows, cwd: projectDir })
        .then((id) => {
          setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, id, exit: undefined } : t)));
          return id;
        });
      opening.current.set(key, opened);
      return opened;
    }, [projectDir]);

    const addTab = useCallback((name?: string): Tab => {
      const tab: Tab = { key: nextKey++, id: null, name: name ?? `طرفية ${nextKey - 1}`, renamed: Boolean(name) };
      setTabs((prev) => [...prev, tab]);
      setActiveKey(tab.key);
      void start(tab.key).catch((err) => {
        opening.current.delete(tab.key);
        setTabs((prev) => prev.map((t) => (t.key === tab.key ? { ...t, exit: null, name: `${t.name} — ${err}` } : t)));
      });
      return tab;
    }, [start]);

    const closeTab = useCallback((key: number) => {
      const tab = tabsRef.current.find((t) => t.key === key);
      if (tab?.id != null) {
        void invoke("term_close", { id: tab.id });       // ينهي الصدفة وكل ما شغّلته
        screens.current.delete(tab.id);
      }
      opening.current.delete(key);
      const rest = tabsRef.current.filter((t) => t.key !== key);
      setTabs(rest);
      if (activeRef.current === key) setActiveKey(rest.length ? rest[rest.length - 1].key : null);
    }, []);

    // أول عرض للوحة يفتح أول طرفية
    useEffect(() => {
      if (visible && tabsRef.current.length === 0 && projectDir) addTab();
    }, [visible, projectDir, addTab]);

    // تغيير المشروع: الطرفيات القديمة كانت في مجلده، فتُغلق
    const project = useRef(projectDir);
    useEffect(() => {
      if (project.current !== projectDir) {
        project.current = projectDir;
        for (const tab of tabsRef.current) closeTab(tab.key);
      }
    }, [projectDir, closeTab]);

    useEffect(() => {
      const offs: Array<() => void> = [];
      let disposed = false;
      const keep = (p: Promise<() => void>) => p.then((un) => (disposed ? un() : offs.push(un)));
      keep(listen<Snapshot>("term-screen", ({ payload }) => {
        // اللقطة تحمل ما تغيّر من الأسطر فقط: تُطبَّق على نموذج الشاشة الكامل
        const held = screens.current.get(payload.id)?.all ?? [];
        const all = held.length === payload.rows ? held.slice() : new Array(payload.rows).fill(undefined);
        for (const line of payload.lines) all[line.y] = line;
        screens.current.set(payload.id, { ...payload, all });
        const tab = tabsRef.current.find((t) => t.id === payload.id);
        if (tab && !tab.renamed && payload.title && payload.title !== tab.name) {
          setTabs((prev) => prev.map((t) => (t.key === tab.key ? { ...t, name: payload.title! } : t)));
        }
        if (tab?.key === activeRef.current) setVersion((v) => v + 1);
      }));
      keep(listen<{ id: number; code: number | null }>("term-exit", ({ payload }) => {
        setTabs((prev) => prev.map((t) => (t.id === payload.id ? { ...t, exit: payload.code } : t)));
      }));
      return () => {
        disposed = true;
        offs.forEach((un) => un());
      };
    }, []);

    // عند إظهار تبويب: الشاشة كاملة من جديد، بحجم اللوحة الحالي
    useEffect(() => {
      if (!visible || active?.id == null) return;
      void invoke("term_resize", { id: active.id, cols: size.current.cols, rows: size.current.rows }).catch(() => undefined);
      setFound(null);
      window.setTimeout(focusTerminal, 30);
    }, [visible, active?.id]);

    const onSize = useCallback((cols: number, rows: number) => {
      if (size.current.cols === cols && size.current.rows === rows) return;
      size.current = { cols, rows };
      const tab = tabsRef.current.find((t) => t.key === activeRef.current);
      if (tab?.id != null) void invoke("term_resize", { id: tab.id, cols, rows }).catch(() => undefined);
    }, []);

    const search = useCallback(async (forward: boolean, text = query) => {
      const tab = tabsRef.current.find((t) => t.key === activeRef.current);
      if (tab?.id == null) return;
      setFound(await invoke<{ total: number; current: number }>("term_search", { id: tab.id, query: text, forward }));
    }, [query]);

    /** طرفية عند سطر الصدفة (لا برنامج يعمل فيها)؟ */
    const idle = async (tab: Tab) =>
      tab.id != null && tab.exit === undefined && !(await invoke<boolean>("term_busy", { id: tab.id }).catch(() => true));

    useImperativeHandle(ref, () => ({
      runCommand: async (command, tabName) => {
        const current = tabsRef.current.find((t) => t.key === activeRef.current);
        let tab = current && (await idle(current)) ? current : undefined;
        if (!tab) {
          // تبويب التشغيل: يُعاد استعماله إن كان خاملاً، وإلا يُفتح جديد
          for (const t of tabsRef.current.filter((x) => x.name === tabName)) {
            if (await idle(t)) tab = t;
          }
        }
        let fresh = false;
        if (!tab) {
          tab = addTab(tabName);
          fresh = true;
        } else {
          setActiveKey(tab.key);
        }
        const id = await start(tab.key);
        // صدفة جديدة: ننتظر أن ترسم سطرها الأول قبل الكتابة، كي لا يسبق الأمرُ السطر
        if (fresh) {
          for (let i = 0; i < 100 && !(screens.current.get(id)?.all.some((l) => l && l.runs.length)); i++) {
            await new Promise((r) => window.setTimeout(r, 30));
          }
          await new Promise((r) => window.setTimeout(r, 150));
        }
        await invoke("term_write", { id, data: `${command}\r` });
        window.setTimeout(focusTerminal, 30);
        return id;
      },
      write: (id, data) => void invoke("term_write", { id, data }).catch(() => undefined),
      focus: focusTerminal,
    }), [addTab, start]);

    const screen = active?.id != null ? screens.current.get(active.id) ?? null : null;

    // منفذ لاختبارات التشغيل الآلي (e2e): حالة الطرفية النشطة وما وصل حقل الإدخال
    if (import.meta.env.DEV && import.meta.env.VITE_E2E === "1") {
      (window as unknown as Record<string, unknown>).__term = {
        id: () => tabsRef.current.find((t) => t.key === activeRef.current)?.id ?? null,
        screen: () => {
          const id = tabsRef.current.find((t) => t.key === activeRef.current)?.id;
          return id != null ? screens.current.get(id) ?? null : null;
        },
        tabs: () => tabsRef.current.map((t) => ({ name: t.name, id: t.id, exit: t.exit })),
        inputLog: () => inputLog,
      };
    }

    return (
      <div
        className="terminal-area" data-testid="terminal-panel" hidden={!visible}
        style={{ height }} data-maximized={maximized} data-side={side}
      >
        <div className="term-tabs" role="tablist" dir={side}>
          {tabs.map((tab) => (
            <div
              key={tab.key}
              role="tab"
              aria-selected={tab.key === activeKey}
              className={`term-tab ${tab.key === activeKey ? "term-tab-active" : ""} ${tab.exit !== undefined ? "term-tab-exited" : ""}`}
              data-testid="term-tab"
              onClick={() => setActiveKey(tab.key)}
              onDoubleClick={() => setRenaming(tab.key)}
              title="نقرتان لإعادة التسمية"
            >
              {renaming === tab.key ? (
                <input
                  className="term-rename" autoFocus defaultValue={tab.name} dir="auto" data-testid="term-rename"
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    const name = e.currentTarget.value.trim();
                    if (name) setTabs((prev) => prev.map((t) => (t.key === tab.key ? { ...t, name, renamed: true } : t)));
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") e.currentTarget.blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <bdi className="term-tab-name">{tab.name}</bdi>
              )}
              <button
                className="term-tab-close" title="إغلاق الطرفية وإنهاء ما يعمل فيها" data-testid="term-close"
                onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}
              >×</button>
            </div>
          ))}
          <button className="terminal-tool" onClick={() => addTab()} disabled={!projectDir} title="طرفية جديدة" data-testid="term-new">＋</button>
          <span className="header-spacer" />
          {!fontFits && <span className="term-warning" title="الخط المختار لا يعرض الحروف العربية بعرض الخلية؛ غيّره من الإعدادات">⚠ الخط لا يناسب العربية</span>}
          <select
            className="term-mode" value={shellMode} onChange={(e) => setShellMode(e.target.value as ShellMode)}
            title="تجربة: اتجاه عرض أسطر الصدفة" data-testid="term-shell-mode"
          >
            <option value="ltr">يساري (الحالي)</option>
            <option value="rtl-align">يميني أ: رصّ الصف</option>
            <option value="rtl-flow">يميني ب: فقرة يمين-يسار</option>
            <option value="rtl-anchor">يميني ب٢: محث مثبَّت</option>
          </select>
          <button className="terminal-tool" onClick={() => setSearchOpen((v) => !v)} title="بحث في السجل (Ctrl+Shift+F)" data-testid="term-search-toggle">🔍</button>
          <button className="terminal-tool" onClick={() => setZoom((z) => z - 1)} title="تصغير الخط (Ctrl+-)" data-testid="term-zoom-out">A−</button>
          <button className="terminal-tool" onClick={() => setZoom((z) => z + 1)} title="تكبير الخط (Ctrl+=)" data-testid="term-zoom-in">A+</button>
          <button className="terminal-tool" onClick={onToggleMaximize} title={maximized ? "استعادة حجم اللوحة" : "تكبير اللوحة"} data-testid="term-maximize">
            {maximized ? "🗗" : "🗖"}
          </button>
          <button className="terminal-tool" onClick={onHide} title="إخفاء الطرفية (Ctrl+`)" data-testid="term-hide">▁</button>
        </div>

        {searchOpen && (
          <div className="term-search">
            <input
              className="field-input" dir="auto" autoFocus value={query} placeholder="ابحث في سجل الطرفية…" data-testid="term-search-input"
              onChange={(e) => { setQuery(e.target.value); setFound(null); }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") void search(e.shiftKey);
                if (e.key === "Escape") { setSearchOpen(false); setQuery(""); focusTerminal(); }
              }}
            />
            <button className="terminal-tool" onClick={() => void search(false)} title="السابق (الأقدم)" data-testid="term-search-prev">▲</button>
            <button className="terminal-tool" onClick={() => void search(true)} title="التالي (الأحدث)">▼</button>
            <span className="term-search-count" data-testid="term-search-count">
              {found === null ? "" : found.total === 0 ? "لا نتائج" : `${found.current} من ${found.total}`}
            </span>
          </div>
        )}

        {active ? (
          <>
            <TerminalView
              key={active.key}
              id={active.id}
              screen={screen}
              fontFamily={family}
              fontSize={pixels}
              extension={extension}
              onLink={onLink}
              search={searchOpen ? query : ""}
              shellMode={shellMode}
              onSize={onSize}
              onFontCheck={setFontFits}
              onShortcut={(e) => {
                if (e.ctrlKey && e.shiftKey && e.code === "KeyF") { e.preventDefault(); setSearchOpen(true); return true; }
                if (e.ctrlKey && !e.shiftKey && (e.key === "=" || e.key === "+")) { e.preventDefault(); setZoom((z) => z + 1); return true; }
                if (e.ctrlKey && !e.shiftKey && e.key === "-") { e.preventDefault(); setZoom((z) => z - 1); return true; }
                if (e.ctrlKey && !e.shiftKey && e.key === "0") { e.preventDefault(); setZoom(0); return true; }
                // صدفة انتهت: Enter يعيد تشغيلها في التبويب نفسه
                if (active.exit !== undefined && e.key === "Enter") {
                  e.preventDefault();
                  opening.current.delete(active.key);
                  if (active.id != null) screens.current.delete(active.id);
                  void start(active.key);
                  return true;
                }
                return active.exit !== undefined;
              }}
            />
            {active.exit !== undefined && (
              <div className="term-exited" data-testid="term-exited">
                انتهت الصدفة{active.exit != null ? ` برمز الخروج ${active.exit}` : ""}. اضغط Enter لتشغيلها من جديد، أو أغلق التبويب.
              </div>
            )}
            {screen && screen.scrollback > 0 && (
              <button
                className="term-to-bottom" data-testid="term-to-bottom"
                onClick={() => active.id != null && void invoke("term_scroll", { id: active.id, delta: 0, bottom: true })}
              >↓ آخر المخرجات ({screen.scrollback} سطر أعلى)</button>
            )}
          </>
        ) : (
          <div className="term-empty">
            {projectDir ? <button className="btn" onClick={() => addTab()}>＋ طرفية جديدة</button> : "افتح مجلد مشروع لتُفتح فيه الطرفية."}
          </div>
        )}
      </div>
    );
  },
);
