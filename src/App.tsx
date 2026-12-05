import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Header } from "./components/Header";
import { CodeEditor, CodeEditorHandle } from "./components/CodeEditor";
import { Tabs } from "./components/Tabs";
import { Explorer, ExplorerHandle } from "./explorer/Explorer";
import { TabsState, closeTab, isWithin, openTab, parentOf, remapPath } from "./explorer/tree";
import { StatusBar } from "./components/StatusBar";
import { Modal } from "./components/Modal";
import {
  About, CompilerOption, Doc, EnvInfo, FileEntry, FixResult, LoadedFile, ProjectState, RecoveryEntry, RunOptions, RunStatus, SOURCE_EXT, SaveResult, Settings,
  STDLIB_PREFIX, isDirty, isStdlibName,
} from "./types";
import { EMPTY_LANGUAGE, LanguageInfo, LanguageTables, buildTables } from "./language/info";
import { CheckResult, CompilerDiagnostic } from "./language/diagnostics";
import { BuildInfo, BuildResult, CPU_NATIVE_FLAG, OPTIMIZE_FLAG, OPTIMIZE_OFF_FLAG, defaultOutput, describeBuild, outputProblem, relativeOutput, runLine, supportsBuild } from "./language/build";
import { Problem, buildProblems, countProblems, dirOf, markersFor, mergeProblems, projectName, resolvePath } from "./language/problems";
import { outputAfter, parseRuntimeErrors } from "./language/runtime";
import { ModuleCandidate, ModuleInfo, ModuleServices } from "./language/assist";
import { ProblemsPanel } from "./components/ProblemsPanel";
import { Notice } from "./components/Notice";
import { DEFAULT_TERMINAL_FONT, DEFAULT_TERMINAL_FONT_SIZE, TerminalPanel, TerminalPanelHandle } from "./terminal/TerminalPanel";
import { shellQuote } from "./terminal/keys";
import { TERMINAL_HEIGHT, clampTerminalHeight } from "./terminal/layout";
import { SHORTCUTS } from "./shortcuts";
import "./styles/editor.css";

const IDLE: RunStatus = { kind: "idle", label: "Ready" };

/** مدة التوقف عن الكتابة قبل الفحص التلقائي (ms). */
const CHECK_DELAY_MS = 1000;
const NO_DIAGNOSTICS: CompilerDiagnostic[] = [];
const NO_PROBLEMS: Problem[] = [];
const EMPTY_TABLES = buildTables(EMPTY_LANGUAGE);
const NO_TABS: TabsState = { tabs: [], preview: null };
/** ارتفاع قائمة المشاكل الافتراضي (شريطها وثلاثة صفوف)، وحدّاه عند السحب. */
const PROBLEMS_HEIGHT = 104;
const PROBLEMS_MIN = 56;
const NO_PROJECT_STATE: ProjectState = { main_file: null, expanded: [], show_hidden: false };

/** ما يُنفَّذ بعد نجاح الحفظ. */
type AfterSave = "nothing" | "run";

type ModalState =
  | { type: "close-tab"; name: string }
  | { type: "conflict"; name: string; then: AfterSave }
  | { type: "exists"; name: string; then: AfterSave }
  | { type: "close" }
  | { type: "switch-project" }
  | { type: "settings" }
  | { type: "about" }
  | { type: "shortcuts" }
  | { type: "build"; target: string }
  | { type: "preset" }
  | { type: "crashed"; logDir: string; since: string };

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  /** نسخ استعادة من تشغيل سابق تنتظر قرار المستخدم (واحدة تلو أخرى)، وآخر محتوى نُسخ لكل ملف في هذا التشغيل. */
  const [recovery, setRecovery] = useState<RecoveryEntry[]>([]);
  const recoverySent = useRef(new Map<string, string>());
  const [active, setActive] = useState<string | null>(null);
  /** تبويبات الملفات المفتوحة بترتيبها، وتبويب المعاينة منها (نقرة واحدة في الشجرة). */
  const [tabs, setTabs] = useState<TabsState>(NO_TABS);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const explorerRef = useRef<ExplorerHandle>(null);
  const [status, setStatus] = useState<RunStatus>(IDLE);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  /** آخر ملف تنفيذي بُني بنجاح (يُعرض شريطه وفيه «تشغيل الناتج»). */
  const [built, setBuilt] = useState<{ source: string; info: BuildInfo } | null>(null);
  /** رسالة إعلامية (تقرير الإصلاح...) تُعرض في شريط محايد، لا شريط الخطأ. */
  const [info, setInfo] = useState<string | null>(null);
  const terminalRef = useRef<TerminalPanelHandle>(null);
  /** لوحة الطرفية: ارتفاعها (يُسحب فاصلها)، مكبَّرة على كل المساحة، أو مخفية. الارتفاع والإخفاء يُحفظان. */
  const [termHeight, setTermHeight] = useState(TERMINAL_HEIGHT);
  const [termMaximized, setTermMaximized] = useState(false);
  const [termHidden, setTermHidden] = useState(false);
  const [dragging, setDragging] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const termHiddenRef = useRef(termHidden);
  termHiddenRef.current = termHidden;
  /** جداول اللغة من المجمّع (فارغة إلى أن يصل الوصف). */
  const [tables, setTables] = useState<LanguageTables>(EMPTY_TABLES);
  /** نتيجة آخر فحص، مع الملف الذي تخصه. */
  const [problems, setProblems] = useState<{ name: string; items: Problem[] } | null>(null);
  /** أخطاء التشغيل من آخر تشغيل (E0429 بموضعي الإنشاء والتحرير...)، ومحتوى الملف عندئذ: تعديله يسقطها. */
  const [runtimeProblems, setRuntimeProblems] = useState<{ name: string; content: string | undefined; items: Problem[] } | null>(null);
  const [problemsOpen, setProblemsOpen] = useState(false);
  /** قائمة المشاكل: ارتفاع صغير يُسحب، وتُطوى إلى شريطها. */
  const [problemsHeight, setProblemsHeight] = useState(PROBLEMS_HEIGHT);
  const [problemsCollapsed, setProblemsCollapsed] = useState(false);
  /** الملف الرئيسي: آخر ملف شُغّل. إن كان يستورد الملف المعروض فُحص معه، فتظهر أخطاء أحدهما في الآخر. */
  const [mainFile, setMainFile] = useState<string | null>(null);
  const mainFileRef = useRef(mainFile);
  mainFileRef.current = mainFile;

  // نسخ حديثة للقراءة داخل المعالجات غير المتزامنة
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const activeRef = useRef(active);
  activeRef.current = active;
  const filesRef = useRef(files);
  filesRef.current = files;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const envRef = useRef(env);
  envRef.current = env;

  const editorRef = useRef<CodeEditorHandle>(null);
  /** لقطة حالة المحرر (مع سجل التراجع) لكل ملف غير معروض حالياً. */
  const editorStates = useRef(new Map<string, unknown>());
  /** التشغيل الجاري من زر التشغيل: الطرفية التي كُتب فيها الأمر، ومؤقّت متابعة انتهائه. */
  const run = useRef({ terminal: null as number | null, timer: 0 });
  const checkSeq = useRef(0);
  /** ملف ← الملف الرئيسي الذي ظهر في فحصه تشخيص يخص ذلك الملف (ليُفحص معه حين يُفتح). */
  const contextOf = useRef(new Map<string, string>());
  const supportsCheckRef = useRef(false);
  /** موضع ينتظر فتح ملفه لينتقل إليه المؤشر. */
  const pendingJump = useRef<{ name: string; line: number; column: number; symbol?: string | null } | null>(null);
  const supportsCheck = tables.info.features.includes("check") && tables.info.features.includes("stdin");
  supportsCheckRef.current = supportsCheck;

  const isRunning = status.kind === "running";
  const activeDoc = active ? docs[active] : undefined;
  /** حالة المشروع المحفوظة، وملفه الرئيسي المعيَّن (زر التشغيل يشغّله ولو كان المعروض ملفاً آخر). */
  const projectState = (settings?.project_dir ? settings.projects?.[settings.project_dir] : undefined) ?? NO_PROJECT_STATE;
  const pinnedMain = projectState.main_file ?? null;
  const pinnedMainRef = useRef(pinnedMain);
  pinnedMainRef.current = pinnedMain;
  /** ما يُشغَّل بعد الحفظ (الملف الرئيسي، أو ملف اختير من الشجرة)، ومؤقّت تحديث قائمة المصادر بعد تغيّر القرص. */
  const pendingRun = useRef<string | null>(null);
  const filesTimer = useRef(0);
  const anyDirty = useMemo(() => Object.values(docs).some(isDirty), [docs]);

  const fail = (err: unknown) => setNotice(typeof err === "string" ? err : String((err as Error)?.message ?? err));

  const updateDoc = useCallback((name: string, patch: Partial<Doc>) => {
    setDocs((prev) => (prev[name] ? { ...prev, [name]: { ...prev[name], ...patch } } : prev));
  }, []);

  // ------------------------------------------------------- المشروع والبيئة

  // وصف اللغة يُطلب من المجمّع حين ينجح فحصه. الفحص الذاتي يجري في الخلفية عند البدء وعند تغيير المجمّع
  // المخصص؛ حالته تصل بحدث «compiler-status»، والواجهة لا تنتظره.
  const envPoll = useRef(0);
  const applyEnv = useCallback(async (found: EnvInfo) => {
    setEnv(found);
    window.clearTimeout(envPoll.current);
    if (found.checking) {
      // النتيجة تصل بحدث «compiler-status»؛ وإن فات الحدث (انتهى الفحص قبل اكتمال تسجيل المستمع) تُسأل الخلفية
      // من جديد، فلا تبقى الواجهة على «يُفحص»
      envPoll.current = window.setTimeout(() => {
        invoke<EnvInfo>("env_info").then((next) => void applyEnvRef.current(next)).catch(() => undefined);
      }, 700);
      return;
    }
    if (!found.ok) {
      setTables(EMPTY_TABLES);          // بلا مجمّع سليم: تحرير نصي فقط، والرسالة في الشريط تشرح
      return;
    }
    try {
      setTables(buildTables(await invoke<LanguageInfo>("language_info")));
    } catch (err) {
      setTables(EMPTY_TABLES);
      fail(`Could not get the language description from the compiler, so highlighting and completion are limited: ${err}`);
    }
  }, []);

  const applyEnvRef = useRef(applyEnv);
  applyEnvRef.current = applyEnv;

  const refreshEnv = useCallback(async () => {
    try {
      await applyEnv(await invoke<EnvInfo>("env_info"));
    } catch (err) {
      fail(err);
    }
  }, [applyEnv]);

  const refreshFiles = useCallback(async () => {
    try {
      setFiles(await invoke<FileEntry[]>("list_files"));
    } catch (err) {
      setFiles([]);
      fail(err);
    }
  }, []);

  const loadProject = useCallback(async (next: Settings) => {
    recoverySent.current.clear();
    setRecovery([]);
    setSettings(next);
    setTermHeight(next.terminal_height || TERMINAL_HEIGHT);
    setTermHidden(Boolean(next.terminal_hidden));
    setDocs({});
    setActive(null);
    tabsRef.current = NO_TABS;
    setTabs(NO_TABS);
    editorStates.current.clear();
    if (next.project_dir) {
      await refreshFiles();
      await refreshEnv();
    } else {
      setFiles([]);
      await refreshEnv();
    }
    setProblems(null);
    setRuntimeProblems(null);
    setMainFile((next.project_dir && next.projects?.[next.project_dir]?.main_file) || null);
    contextOf.current.clear();
    // نسخ استعادة لهذا المشروع لا تبقى بعد إغلاق سليم: وجودها يعني أن تشغيلاً سابقاً انتهى قبل حفظ ما فيها
    if (next.project_dir) invoke<RecoveryEntry[]>("recovery_list").then(setRecovery).catch(() => undefined);
  }, [refreshFiles, refreshEnv]);

  const openProjectDir = useCallback(async (dir: string) => {
    try {
      await loadProject(await invoke<Settings>("open_project", { dir }));
    } catch (err) {
      fail(err);
    }
  }, [loadProject]);

  const pickFolder = useCallback(async () => {
    try {
      const dir = await invoke<string | null>("pick_project_dir");
      if (dir) await openProjectDir(dir);
    } catch (err) {
      fail(err);
    }
  }, [openProjectDir]);

  /**
   * ملفات مُرِّرت إلى المحرر (`meem-editor ملف.م`، النقر المزدوج على ملف .م، أو تشغيل ثانٍ وهو يعمل): ملف داخل
   * المشروع المفتوح يُفتح تبويباً؛ وخارجه يصير مجلده المشروع ثم يُفتح (إلا إن كان في المحرر ما لم يُحفظ)؛ والمجلد مشروعاً.
   */
  const openPaths = async (paths: string[]) => {
    type Target = { path: string; is_dir: boolean; name: string | null; parent: string };
    const targets = await invoke<Target[]>("open_targets", { paths }).catch((err) => { fail(err); return [] as Target[]; });
    for (const t of targets) {
      if (!t.is_dir && !t.path.endsWith(extensionRef.current)) {
        setNotice(`Not a Meem file (${extensionRef.current}): ${t.path}`);
        continue;
      }
      if (t.name && !t.is_dir) {
        await selectFile(t.name, true);
        continue;
      }
      if (Object.values(docsRef.current).some(isDirty)) {
        setNotice(`"${t.path}" is outside the open project, and the editor has unsaved changes: save them, then open it again.`);
        continue;
      }
      await openProjectDir(t.is_dir ? t.path : t.parent);
      if (!t.is_dir) await selectFile(t.path.slice(t.parent.length + 1), true);
    }
  };
  const openPathsRef = useRef(openPaths);
  openPathsRef.current = openPaths;

  useEffect(() => {
    invoke<Settings>("get_settings")
      .then(loadProject)
      .then(() => invoke<string[]>("take_open_files"))
      .then((paths) => (paths.length ? openPathsRef.current(paths) : undefined))
      .catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------- الملفات

  const snapshotActive = () => {
    const name = activeRef.current;
    const snap = editorRef.current?.snapshot();
    if (name && snap) editorStates.current.set(name, snap);
  };

  const dirtyName = (name: string) => {
    const doc = docsRef.current[name];
    return doc ? isDirty(doc) : false;
  };
  const isSource = (name: string | null | undefined): name is string => Boolean(name) && name!.endsWith(extensionRef.current);

  const applyTabs = (next: TabsState) => {
    tabsRef.current = next;
    setTabs(next);
  };

  /** يغلق ملفات مفتوحة (تبويباتها ومحتواها في الذاكرة). المعروض بعدها هو التبويب المجاور. */
  const closeDocs = (names: string[]) => {
    let state = tabsRef.current;
    let shown = activeRef.current;
    for (const name of names) {
      const next = closeTab(state, name, shown);
      state = { tabs: next.tabs, preview: next.preview };
      shown = next.active;
    }
    applyTabs(state);
    for (const name of names) editorStates.current.delete(name);
    setDocs((prev) => Object.fromEntries(Object.entries(prev).filter(([name]) => !names.includes(name))));
    if (shown !== activeRef.current) {
      if (activeRef.current && !names.includes(activeRef.current)) snapshotActive();
      activeRef.current = shown;
      setActive(shown);
    }
  };

  /**
   * يفتح ملفاً من المشروع. pinned = false معاينة (نقرة واحدة في الشجرة): تبويب مائل يحلّ محله ما يُعاين بعده.
   * pinned = true (نقر مزدوج، Enter، روابط الأخطاء) تبويب دائم.
   */
  const selectFile = async (name: string, pinned = true) => {
    try {
      if (!docsRef.current[name]) {
        const f = await invoke<LoadedFile>("read_file", { name });
        const input = f.input ?? "";
        const doc: Doc = {
          name, content: f.content, saved: f.content, stamp: f.stamp, replaceExisting: false,
          input, savedInput: input, revision: 0,
        };
        docsRef.current = { ...docsRef.current, [name]: docsRef.current[name] ?? doc };
        setDocs((prev) => (prev[name] ? prev : { ...prev, [name]: doc }));
      }
      const next = openTab(tabsRef.current, name, pinned, dirtyName);
      applyTabs({ tabs: next.tabs, preview: next.preview });
      if (name !== activeRef.current) {
        if (activeRef.current !== next.replaced) snapshotActive();
        activeRef.current = name;
        setActive(name);
      }
      if (next.replaced && next.replaced !== name) {
        const gone = next.replaced;
        editorStates.current.delete(gone);
        setDocs((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== gone)));
      }
    } catch (err) {
      void showUnreadable(name, err);
    }
  };

  /**
   * ملف لا يُفتح لأنه ليس نصاً بترميز UTF-8: المجمّع (منذ 0.6.0) يعطي له تشخيصاً لفظياً بسطره وعموده وبايته، فيُعرض
   * في قائمة المشاكل كأي تشخيص لا كفشل عام. بلا ملف معروض تُكتب الرسالة نفسها بموضعها في الإشعار.
   */
  const showUnreadable = async (name: string, err: unknown) => {
    if (!supportsCheckRef.current || !String((err as Error)?.message ?? err).includes("UTF-8")) return fail(err);
    try {
      const result = await invoke<CheckResult>("check_code", { name, content: null, others: [] });
      const items = buildProblems(name, result.diagnostics, settingsRef.current?.project_dir ?? "").filter((p) => p.file === name);
      const host = activeRef.current;
      if (items.length === 0) return fail(err);
      if (!host) {
        const d = result.diagnostics.find((x) => x.severity === "error") ?? result.diagnostics[0];
        return fail(`${name}:${d.line}:${d.column}: ${d.message}${d.hint ? `\n${d.hint}` : ""}`);
      }
      setProblems((prev) => ({ name: host, items: prev?.name === host ? mergeProblems(prev.items, items) : items }));
      setProblemsOpen(true);
      setProblemsCollapsed(false);
    } catch {
      fail(err);
    }
  };

  const requestCloseTab = (name: string) => {
    if (dirtyName(name)) setModal({ type: "close-tab", name });
    else closeDocs([name]);
  };

  /** ما يُحفظ للمشروع الحالي (ملفه الرئيسي وحالة شجرته). */
  const saveProjectState = useCallback((patch: Partial<ProjectState>) => {
    const current = settingsRef.current;
    if (!current?.project_dir) return;
    const next: ProjectState = { ...NO_PROJECT_STATE, ...current.projects?.[current.project_dir], ...patch };
    settingsRef.current = { ...current, projects: { ...current.projects, [current.project_dir]: next } };
    setSettings(settingsRef.current);
    invoke<Settings>("set_project_state", { project: next }).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setProjectMain = (path: string | null) => {
    saveProjectState({ main_file: path });
    if (path) setMainFile(path);
  };

  /** بعد إعادة تسمية أو نقل على القرص: التبويبات المفتوحة تتبع مسارها الجديد بمحتواها وتعديلاتها غير المحفوظة وسجل تراجعها. */
  const handleRenamed = (from: string, to: string) => {
    const map = (name: string) => remapPath(name, from, to);
    snapshotActive();
    for (const [key, snap] of [...editorStates.current]) {
      if (map(key) !== key) {
        editorStates.current.delete(key);
        editorStates.current.set(map(key), snap);
      }
    }
    const moved = (prev: Record<string, Doc>) => Object.fromEntries(Object.values(prev).map((doc) => {
      const name = map(doc.name);
      // ملف الإدخال (.in) لا يتبع الملف عند إعادة تسميته: يُحفظ من جديد بجوار الاسم الجديد عند التشغيل
      return [name, name === doc.name ? doc : { ...doc, name, savedInput: "", missing: false }];
    }));
    docsRef.current = moved(docsRef.current);
    setDocs(moved);
    applyTabs({ tabs: tabsRef.current.tabs.map(map), preview: tabsRef.current.preview === null ? null : map(tabsRef.current.preview) });
    if (activeRef.current && map(activeRef.current) !== activeRef.current) {
      activeRef.current = map(activeRef.current);
      setActive(activeRef.current);
    }
    setMainFile((main) => (main ? map(main) : main));
    const pinned = pinnedMainRef.current;
    if (pinned && map(pinned) !== pinned) saveProjectState({ main_file: map(pinned) });
    contextOf.current = new Map([...contextOf.current].map(([file, main]) => [map(file), map(main)]));
    void refreshFiles();
  };

  /** بعد حذف من الشجرة: تبويبات المحذوف تُغلق (المستخدم أُنذر بما فيها من تعديلات غير محفوظة قبل التأكيد). */
  const handleRemoved = (paths: string[]) => {
    const gone = (name: string) => paths.some((p) => isWithin(name, p));
    closeDocs(Object.keys(docsRef.current).filter(gone));
    setMainFile((main) => (main && gone(main) ? null : main));
    if (pinnedMainRef.current && gone(pinnedMainRef.current)) saveProjectState({ main_file: null });
    void refreshFiles();
  };

  /**
   * القرص تغيّر في هذه المجلدات (من الطرفية أو برنامج آخر): قائمة المصادر تُحدَّث، والملف المفتوح بلا تعديلات
   * يأخذ محتواه الجديد؛ ما فيه تعديلات غير محفوظة لا يُمسّ (الحفظ يسأل عند التعارض)، وما حُذف يبقى تبويبه معلَّماً.
   */
  const handleDiskChange = (dirs: string[]) => {
    window.clearTimeout(filesTimer.current);
    filesTimer.current = window.setTimeout(() => void refreshFiles(), 500);
    for (const doc of Object.values(docsRef.current)) {
      if (doc.readOnly || !dirs.includes(parentOf(doc.name))) continue;
      const name = doc.name;
      invoke<LoadedFile>("read_file", { name }).then((f) => {
        const current = docsRef.current[name];
        if (!current) return;
        if (f.stamp === current.stamp || isDirty(current)) {
          if (current.missing) updateDoc(name, { missing: false });
          return;
        }
        editorStates.current.delete(name);
        updateDoc(name, { content: f.content, saved: f.content, stamp: f.stamp, revision: current.revision + 1, missing: false });
      }).catch(() => {
        if (docsRef.current[name] && !docsRef.current[name].missing) updateDoc(name, { missing: true });
      });
    }
  };

  const reloadDoc = async (name: string) => {
    const f = await invoke<LoadedFile>("read_file", { name });
    editorStates.current.delete(name);
    const prev = docsRef.current[name];
    updateDoc(name, {
      content: f.content, saved: f.content, stamp: f.stamp, replaceExisting: false,
      revision: (prev?.revision ?? 0) + 1,
    });
  };

  /** يحفظ الملف إن لم يتغير على القرص من خارج المحرر؛ force بعد موافقة المستخدم على الاستبدال. */
  const saveDoc = async (name: string, force: boolean): Promise<SaveResult["status"]> => {
    const doc = docsRef.current[name];
    if (!doc || doc.readOnly) return "saved";
    const content = doc.content;
    const res = await invoke<SaveResult>("save_file", {
      name, content, expectedStamp: doc.stamp, force: force || doc.replaceExisting,
    });
    if (res.status === "saved") {
      updateDoc(name, { saved: content, stamp: res.stamp, replaceExisting: false, missing: false });
    }
    return res.status;
  };

  /**
   * التشغيل: الملف محفوظ الآن، فيُكتب أمره في الطرفية النشطة (أو في تبويب «تشغيل» إن كانت مشغولة):
   *   meem 'الملف' [الخيارات المفعّلة] [الوسائط الإضافية] [< 'الملف.in']
   * كل وسيط مقتبس للصدفة، فتعمل المسارات التي فيها فراغات ورموز عربية.
   */
  const startRun = async (name: string) => {
    const doc = docsRef.current[name];
    try {
      // الفحص الذاتي للمجمّع ما زال يجري (بدء المحرر): الأمر ينتظره في الخلفية، والواجهة تبقى تتفاعل
      if (envRef.current?.checking) setStatus({ kind: "idle", label: "⏳ Waiting for the compiler check…" });
      const { command, program, dir, args } = await invoke<{ command: string; program: string; dir: string; args: string[] }>("run_command", { name });
      const words = [name, ...args].map(shellQuote);
      // الإدخال الجاهز (ملف اسم.in بجوار الملف): يُوجَّه إلى البرنامج كما في الطرفية
      if (doc ? doc.input.trim() !== "" : filesRef.current.some((f) => f.name === name && f.has_input)) {
        if (doc && doc.input !== doc.savedInput) {
          await invoke("save_input", { name, content: doc.input });
          updateDoc(name, { savedInput: doc.input });
        }
        words.push("<", shellQuote(name.slice(0, -SOURCE_EXT.length) + ".in"));
      }
      // التشغيل يقرأ الملفات المستوردة من القرص: ما لم يُحفظ منها لا يراه البرنامج
      const unsaved = unsavedExcept(name).map((d) => d.name);
      if (unsaved.length) setInfo(`⚠ Open files with unsaved changes that the run does not see: ${unsaved.join(", ")}`);
      setMainFile(name);
      if (termHiddenRef.current) toggleTerminal();           // الطرفية هي وسيلة التشغيل الوحيدة: تُظهَر
      // «meem» القصير حيث مجلد المجمّع الحالي في مسار الطرفية (كل طرفية يفتحها المحرر)، ومساره الكامل في
      // طرفية فُتحت قبل تغيير المجمّع المخصص
      setRuntimeProblems(null);
      let sent = "";
      const terminal = await terminalRef.current!.runCommand(async (id) => {
        const current = await invoke<boolean>("term_has_compiler", { id, dir }).catch(() => false);
        sent = [current ? command : shellQuote(program), ...words].join(" ");
        return sent;
      }, "Run");
      watchRun(terminal, name, sent);
    } catch (err) {
      fail(err);
      setStatus({ kind: "failed", label: "❌ Could not start the run" });
    }
  };

  /** يتابع برنامجاً كُتب أمره في طرفية: «يعمل» حتى تعود الطرفية إلى سطر الصدفة (لا برنامج في واجهتها). */
  const watchRun = (terminal: number, label: string, runCommand?: string) => {
    const started = Date.now();
    run.current.terminal = terminal;
    setStatus({ kind: "running", label: `⏳ Running: ${label}` });
    window.clearInterval(run.current.timer);
    let quiet = 0;
    run.current.timer = window.setInterval(async () => {
      const busy = await invoke<boolean>("term_busy", { id: terminal }).catch(() => false);
      quiet = busy ? 0 : quiet + 1;
      if (quiet >= 2 && run.current.terminal === terminal) {
        window.clearInterval(run.current.timer);
        run.current.terminal = null;
        setStatus({ kind: "finished", label: `■ Run finished: ${label} · ${((Date.now() - started) / 1000).toFixed(1)} s` });
        // أخطاء التشغيل (لا يبلّغها الفحص): من مخرجات هذا التشغيل في الطرفية إلى قائمة المشاكل
        if (runCommand) {
          invoke<string[]>("term_tail", { id: terminal, lines: 400 }).then((lines) => {
            const items = parseRuntimeErrors(outputAfter(lines, runCommand), label);
            if (!items.length) return;
            setRuntimeProblems({ name: label, content: docsRef.current[label]?.content, items });
            setProblemsOpen(true);
            setProblemsCollapsed(false);
          }).catch(() => undefined);
        }
      }
    }, 150);
  };

  /**
   * «بناء»: ملف تنفيذي مستقل من target (meem build --json). يُبنى ما على القرص، فالمعروض والهدف يُحفظان أولاً.
   * التشخيصات (أخطاء الترجمة والربط والتحذيرات) تدخل قائمة المشاكل نفسها؛ والنجاح شريط فيه «تشغيل الناتج».
   */
  const startBuild = async (target: string, output: string, flags: string[]) => {
    setModal(null);
    try {
      for (const name of [activeRef.current, target]) {
        if (!name || !dirtyName(name)) continue;
        const saved = await saveDoc(name, false);
        if (saved !== "saved") return setModal({ type: saved, name, then: "nothing" });
      }
      const unsaved = unsavedExcept(target).map((d) => d.name);
      if (unsaved.length) setInfo(`⚠ Open files with unsaved changes that the build does not see: ${unsaved.join(", ")}`);
      setBuilt(null);
      setStatus({ kind: "idle", label: `🔨 Building: ${target}…` });
      const result = await invoke<BuildResult>("build_program", { name: target, output: output.trim() || null, flags });
      const projectDir = settingsRef.current?.project_dir ?? "";
      const items = buildProblems(target, result.diagnostics ?? [], projectDir);
      // تشخيصات البناء في قائمة المشاكل نفسها (تبقى حتى الفحص التالي للملف المعروض)
      setProblems({ name: activeRef.current ?? target, items });
      if (items.length) {
        setProblemsOpen(true);
        setProblemsCollapsed(false);
      }
      if (result.build) {
        setBuilt({ source: target, info: result.build });
        setStatus({ kind: "finished", label: `✔ Built: ${relativeOutput(result.build.output, projectDir)}` });
      } else {
        setStatus({ kind: "failed", label: `❌ Build failed: ${result.summary?.errors ?? items.length} error(s)` });
      }
    } catch (err) {
      fail(err);
      setStatus({ kind: "failed", label: "❌ Could not build" });
    }
  };

  /** يشغّل الملف المبني في الطرفية (./الناتج)، كما يكتبه المستخدم. */
  const runBuilt = async () => {
    if (!built || isRunning) return;
    try {
      const projectDir = settingsRef.current?.project_dir ?? "";
      if (termHiddenRef.current) toggleTerminal();
      const terminal = await terminalRef.current!.runCommand(runLine(built.info.output, projectDir), "Run");
      watchRun(terminal, relativeOutput(built.info.output, projectDir));
    } catch (err) {
      fail(err);
    }
  };

  const saveThen = async (name: string, then: AfterSave, force = false) => {
    try {
      const result = await saveDoc(name, force);
      if (result === "saved") {
        setModal(null);
        if (then !== "run") return;
        // المشغَّل قد يكون غير المحفوظ الآن (الملف الرئيسي للمشروع): إن كان مفتوحاً بتعديلات حُفظ هو أيضاً
        const target = pendingRun.current ?? name;
        if (target !== name && dirtyName(target)) {
          const other = await saveDoc(target, false);
          if (other !== "saved") return setModal({ type: other, name: target, then });
        }
        await startRun(target);
      } else {
        setModal({ type: result, name, then });
      }
    } catch (err) {
      setModal(null);
      fail(err);
    }
  };

  const handleSave = () => {
    if (docsRef.current[activeRef.current ?? ""]?.readOnly) {
      setNotice("This file is from the standard library and is read-only: it cannot be saved.");
      return;
    }
    if (activeRef.current) void saveThen(activeRef.current, "nothing");
  };

  /** ما يشغّله زر التشغيل: الملف الرئيسي المعيَّن للمشروع، وإلا الملف المعروض إن كان مصدرياً. */
  const runTargetOf = (shown: string | null) => pinnedMainRef.current ?? (isSource(shown) && !isStdlibName(shown) ? shown : null);

  /** يحفظ المعروض (والمشغَّل إن كان مفتوحاً بتعديلات) ثم يشغّل target؛ الحفظ يتحقق أن الملف لم يتغير على القرص. */
  const runFile = (target: string) => {
    if (isRunning) return;
    pendingRun.current = target;
    const first = activeRef.current && docsRef.current[activeRef.current] ? activeRef.current : docsRef.current[target] ? target : null;
    if (first) void saveThen(first, "run");
    else void startRun(target);
  };

  const handleRun = () => {
    const target = runTargetOf(activeRef.current);
    if (target) runFile(target);
  };

  // «إصلاح الصيغة القديمة»: المجمّع يصحّح نسخة مؤقتة من نص المحرر، والناتج يُطبَّق على المحرر
  // كتعديل واحد (Ctrl+Z يلغيه). الملف على القرص لا يُمسّ؛ يبقى «غير محفوظ» حتى يحفظه المستخدم.
  const handleFix = async () => {
    const name = activeRef.current;
    const view = editorRef.current?.view();
    if (!name || !view || fixing || isStdlibName(name)) return;
    const content = view.state.doc.toString();
    setFixing(true);
    try {
      const result = await invoke<FixResult>("fix_code", { name, content, others: unsavedExcept(name) });
      const report = result.report.trim();
      let outcome: string;
      if (result.fixed === null) {
        outcome = "Nothing changed in the editor.";
      } else if (activeRef.current !== name || editorRef.current?.view()?.state.doc.toString() !== content) {
        outcome = "The text changed during the fix, so it was not applied; try again.";
      } else if (editorRef.current!.applyFix(result.fixed)) {
        outcome = "The fix was applied in the editor: Ctrl+Z undoes it, and the file on disk is unchanged until you save.";
      } else {
        outcome = "The result matches what is in the editor.";
      }
      // التقرير (ما أُصلح وما تُرك، أو الأخطاء التي منعت الإصلاح) يُعرض في لوحة المخرجات
      setInfo(`🛠 Fix old syntax — ${name}\n${report ? report + "\n" : ""}${outcome}`);
    } catch (err) {
      fail(err);
    } finally {
      setFixing(false);
    }
  };

  const handleStop = () => {
    // الإيقاف = Ctrl+C في الطرفية التي يعمل فيها البرنامج
    if (run.current.terminal !== null) terminalRef.current?.write(run.current.terminal, "\x03");
  };

  const savePreset = async () => {
    const doc = activeDoc;
    if (!doc) return;
    try {
      if (doc.stamp === null) {
        fail("Save the file before saving its input file");
        return;
      }
      await invoke("save_input", { name: doc.name, content: doc.input });
      updateDoc(doc.name, { savedInput: doc.input });
      await refreshFiles();
    } catch (err) {
      fail(err);
    }
  };

  const saveAllThenClose = async () => {
    try {
      for (const doc of Object.values(docsRef.current).filter(isDirty)) {
        const result = await saveDoc(doc.name, false);
        if (result !== "saved") {
          setActive(doc.name);
          setModal({ type: result, name: doc.name, then: "nothing" });
          return;
        }
      }
      await invoke("confirm_close");
    } catch (err) {
      setModal(null);
      fail(err);
    }
  };

  // ------------------------------------------------------- الأحداث والاختصارات

  useEffect(() => {
    invoke("set_dirty", { dirty: anyDirty }).catch(() => {});
  }, [anyDirty]);

  // «تشغيل سريع (--release)» ظاهر بجانب زر التشغيل إن أعلنه المجمّع الحالي (ميم 0.10.0 وما بعده)
  const [releaseSupported, setReleaseSupported] = useState(false);
  // لا يُسأل المجمّع أثناء فحصه الذاتي: compiler_options ينتظر نتيجته فيشغل خيطاً من خيوط الأوامر حتى ينتهي
  const envReady = env && !env.checking ? `${env.meem}\u0000${env.build}` : null;
  useEffect(() => {
    if (envReady === null) return;
    let alive = true;
    invoke<RunOptions>("compiler_options")
      .then((r) => alive && setReleaseSupported(r.options.some((o) => o.flag === "--release")))
      .catch(() => alive && setReleaseSupported(false));
    return () => { alive = false; };
  }, [envReady]);
  const toggleFastRun = async () => {
    const current = settingsRef.current;
    if (!current) return;
    const on = !current.run_flags?.["--release"];
    try {
      setSettings(await invoke<Settings>("set_settings", { settings: { ...current, run_flags: { ...current.run_flags, "--release": on } } }));
    } catch (err) {
      fail(err);
    }
  };

  // استعادة ما لم يُحفظ: كل ملف معدّل غير محفوظ (محتواه أو «إدخاله الجاهز») يُنسخ إلى مجلد الاستعادة كل 10 ثوانٍ وعند
  // فقدان النافذة التركيز (إن تغيّر منذ آخر نسخة)، ونسخته تُحذف حين يُحفظ أو يُتخلّى عنه أو يُغلق تبويبه
  const unsaved = (doc: Doc) => isDirty(doc) || doc.input !== doc.savedInput;
  const copyKey = (doc: Doc) => `${doc.content}\u0000${doc.input !== doc.savedInput ? doc.input : ""}`;
  const dropCleanCopies = useCallback(() => {
    const sent = recoverySent.current;
    for (const name of [...sent.keys()]) {
      const doc = docsRef.current[name];
      if (doc && unsaved(doc)) continue;
      sent.delete(name);
      invoke("recovery_drop", { name }).catch(() => undefined);
    }
  }, []);
  const copyUnsaved = useCallback(() => {
    const sent = recoverySent.current;
    for (const doc of Object.values(docsRef.current)) {
      const key = copyKey(doc);
      if (!unsaved(doc) || sent.get(doc.name) === key) continue;
      const { name, content } = doc;
      const input = doc.input !== doc.savedInput ? doc.input : null;
      sent.set(name, key);
      invoke("recovery_save", { name, content, input }).catch(() => { if (sent.get(name) === key) sent.delete(name); });
    }
    dropCleanCopies();
  }, [dropCleanCopies]);
  useEffect(dropCleanCopies, [docs, dropCleanCopies]);
  useEffect(() => {
    const timer = window.setInterval(copyUnsaved, 10_000);
    const onHidden = () => { if (document.visibilityState === "hidden") copyUnsaved(); };
    window.addEventListener("blur", copyUnsaved);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("blur", copyUnsaved);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [copyUnsaved]);

  /** يفتح نسخة الاستعادة في تبويبها معدّلةً غير محفوظة: المحفوظ ما على القرص (أو لا شيء إن حُذف الملف). */
  const restoreCopy = async (entry: RecoveryEntry) => {
    setRecovery((queue) => queue.slice(1));
    const { name } = entry;
    try {
      const copy = await invoke<{ content: string; input: string | null }>("recovery_read", { name });
      const { content } = copy;
      const open = docsRef.current[name];
      let restored: Doc;
      if (open) {
        editorStates.current.delete(name);
        restored = { ...open, content, input: copy.input ?? open.input, revision: open.revision + 1 };
        updateDoc(name, { content, input: restored.input, revision: restored.revision });
      } else {
        const disk = entry.exists ? await invoke<LoadedFile>("read_file", { name }).catch(() => null) : null;
        const savedInput = disk?.input ?? "";
        restored = {
          name, content, saved: disk?.content ?? "", stamp: disk?.stamp ?? null, replaceExisting: false,
          input: copy.input ?? savedInput, savedInput, revision: 0, missing: !disk,
        };
        setDocs((prev) => ({ ...prev, [name]: restored }));
      }
      docsRef.current = { ...docsRef.current, [name]: restored };
      // النسخة تبقى حتى يُحفظ الملف وإدخاله (أو يُتخلّى عنهما)
      recoverySent.current.set(name, copyKey(restored));
      await selectFile(name);
    } catch (err) {
      fail(err);
    }
  };
  const ignoreCopy = (entry: RecoveryEntry) => {
    setRecovery((queue) => queue.slice(1));
    invoke("recovery_drop", { name: entry.name }).catch(() => undefined);
  };

  // الفحص أثناء الكتابة: بعد توقف ثانية يُفحص محتوى المحرر (دون حفظ ولا تنفيذ) وتُحدَّث العلامات
  const extension = tables.info.file_extension ?? SOURCE_EXT;
  const extensionRef = useRef(extension);
  extensionRef.current = extension;
  // الفحص واللغة للملفات المصدرية فقط؛ غيرها (نص، إدخال...) يُحرَّر نصاً عادياً
  const checkName = activeDoc && !activeDoc.readOnly && activeDoc.name.endsWith(extension) ? activeDoc.name : null;
  const checkContent = activeDoc?.content ?? "";
  // الفحص يتبع خيار --strict: تغييره في الإعدادات يعيد الفحص
  // الفحص يُمرَّر إليه ما فعّله المستخدم من خيارات التشغيل (--strict، --no-unsafe ...): يُعاد حين تتغيّر
  const checkFlags = `${settings?.run_profile ?? ""}|${JSON.stringify(settings?.run_flags ?? {})}`;

  // ما يسأل عنه الإكمالُ المجمّعَ عن الوحدات، للملف المعروض وبمحتوى المحرر الحالي. الجواب يُحفظ
  // لحظات (الإكمال يسأل مع كل حرف) ثم يُسأل من جديد، فتعديل الوحدة يظهر بعد قليل.
  const moduleServices = useMemo<ModuleServices>(() => {
    const cache = new Map<string, { at: number; value: Promise<unknown> }>();
    const cached = <T,>(key: string, load: () => Promise<T>): Promise<T> => {
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < 1500) return hit.value as Promise<T>;
      const value = load();
      cache.set(key, { at: Date.now(), value });
      return value;
    };
    return {
      moduleInfo: (spec) => {
        const name = activeRef.current;
        if (!name) return Promise.resolve(null);
        return cached(`info\u0000${name}\u0000${spec}`, () =>
          invoke<ModuleInfo | null>("module_info", { name, spec, others: unsavedExcept(name) }));
      },
      availableModules: () => {
        const name = activeRef.current;
        if (!name) return Promise.resolve([]);
        return cached(`list\u0000${name}`, () => invoke<{ modules: ModuleCandidate[] }>("available_modules", { name }).then((r) => r.modules ?? []));
      },
      openDefinition: (target) => openDefinitionRef.current(target),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** الملفات المفتوحة المعدّلة غير المحفوظة (عدا واحداً): تُمرَّر للمجمّع ليحلّ الاستيراد من محتوى المحرر. */
  const unsavedExcept = (except: string) =>
    Object.values(docsRef.current).filter((d) => d.name !== except && isDirty(d)).map((d) => ({ name: d.name, content: d.content }));

  useEffect(() => {
    if (!checkName || !supportsCheck) return;
    const seq = ++checkSeq.current;
    const timer = window.setTimeout(async () => {
      try {
        const result = await invoke<CheckResult>("check_code", {
          name: checkName, content: checkContent, others: unsavedExcept(checkName),
        });
        const projectDir = settingsRef.current?.project_dir ?? "";
        let items = buildProblems(checkName, result.diagnostics, projectDir);
        // هذا الملف جزء من برنامج ملفه الرئيسي غيره (آخر ما شُغّل، أو ملف ظهر في فحصه تشخيص يخص هذا
        // الملف): يُفحص البرنامج كله بالمحتوى الحالي، فتُرى فيه أخطاؤه هناك وأثر تعديله على البرنامج.
        const context = [contextOf.current.get(checkName), mainFile].filter((m): m is string => Boolean(m) && m !== checkName);
        for (const main of new Set(context)) try {
          const open = docsRef.current[main];
          const program = await invoke<CheckResult>("check_code", {
            name: main, content: open ? open.content : null, others: unsavedExcept(main),
          });
          const whole = buildProblems(main, program.diagnostics, projectDir);
          // هل هذا الملف من ملفات ذلك البرنامج؟ قائمة files من المجمّع (مباشرة وغير مباشرة)، أو ذُكر في تشخيص
          const part = (program.files ?? []).some((f) => projectName(projectDir, f.path) === checkName);
          const mentions = whole.some((p) => p.file === checkName || p.related.some((r) => r.file === checkName));
          if (part || mentions) items = mergeProblems(items, whole);
          else if (contextOf.current.get(checkName) === main) contextOf.current.delete(checkName);
        } catch (err) {
          console.warn(`Could not check the main file ${main}:`, err);      // حُذف أو تعذّرت قراءته: يكفي فحص الملف نفسه
        }
        if (seq !== checkSeq.current) return;
        // الملفات الأخرى التي ذُكرت في فحص هذا الملف: حين تُفتح يُفحص هذا البرنامج معها
        for (const p of items) {
          for (const file of [p.file, ...p.related.map((r) => r.file)]) {
            if (file && file !== p.main) contextOf.current.set(file, p.main);
          }
        }
        setProblems({ name: checkName, items });
      } catch (err) {
        if (seq === checkSeq.current) setProblems(null);
        console.warn("Could not check:", err);
      }
    }, CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkName, checkContent, supportsCheck, checkFlags, mainFile, extension]);

  /** تعريف في ملف وحدة مستوردة: يُفتح إن كان في المشروع ويُحدَّد الاسم فيه؛ وما خارجه (المكتبة القياسية) لا يُفتح. */
  const openDefinition = (target: { file: string; standard: boolean; member: string | null; line: number | null }) => {
    const inProject = projectName(settingsRef.current?.project_dir ?? "", target.file);
    const where = `${target.file}${target.line ? `:${target.line}` : ""}`;
    if (!inProject && target.standard) {
      void openStandard(target.file, target.member, target.line);
      return;
    }
    if (!inProject) {
      setNotice(`The definition is in ${where}, outside the project folder, so it is not opened in the editor.`);
      return;
    }
    const name = inProject;
    if (name === activeRef.current) {
      if (!(target.member && editorRef.current?.revealDefinition(target.member))) editorRef.current?.jumpTo(target.line ?? 1, 1);
      return;
    }
    pendingJump.current = { name, line: target.line ?? 1, column: 1, symbol: target.member };
    void selectFile(name);
  };
  /**
   * ملف من المكتبة القياسية في تبويب للقراءة فقط («<stdlib>/اسم.م»). المحتوى من الخلفية التي تسأل المجمّع عن
   * الوحدة باسمها وتقرأ ملفها إن كان قياسياً، لا من مسار يمرّره المحرر.
   */
  const openStandard = async (file: string, member: string | null, line: number | null) => {
    const base = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
    const name = `${STDLIB_PREFIX}${base}`;
    try {
      if (!docsRef.current[name]) {
        const module = base.endsWith(extensionRef.current) ? base.slice(0, -extensionRef.current.length) : base;
        const got = await invoke<{ file: string; content: string }>("standard_module_source", { module });
        const doc: Doc = {
          name, content: got.content, saved: got.content, stamp: null, replaceExisting: false,
          input: "", savedInput: "", revision: 0, readOnly: { path: got.file },
        };
        docsRef.current = { ...docsRef.current, [name]: doc };
        setDocs((prev) => (prev[name] ? prev : { ...prev, [name]: doc }));
      }
      const next = openTab(tabsRef.current, name, true, dirtyName);
      applyTabs({ tabs: next.tabs, preview: next.preview });
      if (name === activeRef.current) {
        if (!(member && editorRef.current?.revealDefinition(member))) editorRef.current?.jumpTo(line ?? 1, 1);
        return;
      }
      pendingJump.current = { name, line: line ?? 1, column: 1, symbol: member };
      snapshotActive();
      activeRef.current = name;
      setActive(name);
    } catch (err) {
      fail(err);
    }
  };
  const openDefinitionRef = useRef(openDefinition);
  openDefinitionRef.current = openDefinition;

  /** يفتح ملفاً من المشروع (إن لم يكن معروضاً) وينقل المؤشر إلى (سطر، عمود). */
  const openAt = (name: string, line: number, column: number) => {
    if (name === activeRef.current) {
      editorRef.current?.jumpTo(line, column);
    } else {
      pendingJump.current = { name, line, column };
      void selectFile(name);
    }
  };

  /**
   * موضع في ناتج الطرفية: «ملف.م:N:M» نسبي لمجلد المشروع (حيث تعمل الصدفة) أو لمجلد الملف الرئيسي؛
   * و«سطر N:M» بلا اسم ملف يخص الملف الرئيسي (آخر ما شُغّل)، وإلا الملف المعروض.
   */
  const jumpFromTerminal = (file: string | null, line: number, column: number) => {
    const main = mainFileRef.current ?? activeRef.current;
    if (file === null) {
      if (main) openAt(main, line, column);
      return;
    }
    const known = new Set(filesRef.current.map((f) => f.name));
    const candidates = [main ? resolvePath(dirOf(main), file) : null, resolvePath("", file)];
    const name = candidates.find((c) => c !== null && known.has(c)) ?? candidates.find((c) => c !== null);
    if (!name) return setNotice(`The file ${file} is outside the project folder, so it is not opened in the editor.`);
    openAt(name, line, column);
  };

  useEffect(() => {
    const jump = pendingJump.current;
    if (jump && jump.name === active) {
      pendingJump.current = null;
      window.setTimeout(() => {
        if (!(jump.symbol && editorRef.current?.revealDefinition(jump.symbol))) editorRef.current?.jumpTo(jump.line, jump.column);
      }, 80);
    }
    // الملف المعروض يُكشف في الشجرة (تُفتح مجلداته ويُحدَّد)
    if (active && !isStdlibName(active)) void explorerRef.current?.reveal(active);
  }, [active]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (p: Promise<() => void>) =>
      p.then((un) => (disposed ? un() : unlisteners.push(un)));

    track(listen("close-requested", () => setModal({ type: "close" })));
    // تشغيل ثانٍ للمحرر مرّر ملفات: تُفتح في هذه النافذة
    track(listen<{ files: string[] }>("open-files", (event) => void openPathsRef.current(event.payload.files)));
    // أُغلق المحرر في التشغيل السابق على نحو غير متوقع (علامة التشغيل باقية): يُخبر المستخدم ويُدلّ على السجل
    invoke<{ unexpected: boolean; previous_start: string; log_dir: string }>("crash_status")
      .then((s) => { if (!disposed && s.unexpected) setModal({ type: "crashed", logDir: s.log_dir, since: s.previous_start }); })
      .catch(() => undefined);
    track(listen<EnvInfo>("compiler-status", (event) => void applyEnv(event.payload)));

    return () => {
      disposed = true;
      unlisteners.forEach((un) => un());
    };
  }, []);

  /** يحفظ حجم اللوحة وحالتها في الإعدادات (بين الجلسات). */
  const saveTerminalLayout = useCallback((patch: Partial<Settings>) => {
    const current = settingsRef.current;
    if (!current) return;
    invoke<Settings>("set_settings", { settings: { ...current, ...patch } }).then(setSettings).catch(() => undefined);
  }, []);

  const toggleTerminal = useCallback(() => {
    setTermHidden((hidden) => {
      saveTerminalLayout({ terminal_hidden: !hidden });
      if (hidden) window.setTimeout(() => terminalRef.current?.focus(), 60);
      return !hidden;
    });
  }, [saveTerminalLayout]);

  /** سحب الفاصل: ارتفاع اللوحة = المسافة من المؤشر إلى أسفل المساحة، بين حدّ أدنى وما يُبقي للمحرر حدّه الأدنى. */
  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const box = mainRef.current!.getBoundingClientRect();
    let latest = termHeight;
    setDragging(true);
    setTermMaximized(false);
    const move = (ev: MouseEvent) => {
      latest = clampTerminalHeight(box.bottom - ev.clientY, box.height);
      setTermHeight(latest);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      setDragging(false);
      saveTerminalLayout({ terminal_height: Math.round(latest) });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  /** سحب الحافة العليا لقائمة المشاكل: بين حدّ أدنى ونصف المساحة، والمحرر يحتفظ بحدّه الأدنى (CSS). */
  const startProblemsDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const box = mainRef.current!.getBoundingClientRect();
    const startY = e.clientY;
    const startHeight = problemsHeight;
    const move = (ev: MouseEvent) => setProblemsHeight(Math.round(Math.max(PROBLEMS_MIN, Math.min(box.height / 2, startHeight + (startY - ev.clientY)))));
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+` (المفتاح نفسه أياً كان التخطيط): إظهار الطرفية أو إخفاؤها
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        toggleTerminal();
        return;
      }
      // F1: نافذة الاختصارات (إن لم تكن نافذة أخرى مفتوحة)
      if (e.key === "F1" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        setModal((m) => m ?? { type: "shortcuts" });
        return;
      }
      // داخل الطرفية Ctrl+S للبرنامج الجاري فيها لا للمحرر
      if ((e.target as HTMLElement | null)?.closest?.(".tbox")) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyW" && activeRef.current) {
        e.preventDefault();
        requestCloseTab(activeRef.current);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // منفذ لاختبارات التشغيل الآلي (e2e/) — لا يُفعَّل إلا في وضع التطوير مع VITE_E2E=1
  useEffect(() => {
    if (import.meta.env.DEV && import.meta.env.VITE_E2E === "1") {
      (window as unknown as Record<string, unknown>).__mce = {
        openProject: openProjectDir,
        openFile: (name: string, pinned = true) => selectFile(name, pinned),
        explorer: () => explorerRef.current,
        tabs: () => tabsRef.current,
        docs: () => docsRef.current,
        active: () => activeRef.current,
        settings: () => settingsRef.current,
        view: () => editorRef.current?.view() ?? null,
        tables: () => tables,
        problems: () => problems,
      };
    }
  }, [openProjectDir, tables, problems]);

  // ---------------------------------------------------------------- العرض

  const dirtyNames = useMemo(() => new Set(Object.values(docs).filter(isDirty).map((d) => d.name)), [docs]);
  const tabItems = useMemo(
    () => tabs.tabs.filter((name) => docs[name]).map((name) => ({
      name, dirty: isDirty(docs[name]), preview: tabs.preview === name, missing: Boolean(docs[name].missing),
      readOnly: Boolean(docs[name].readOnly), source: name.endsWith(extension),
    })),
    [tabs, docs, extension],
  );
  const explorerInitial = useMemo(
    () => ({ expanded: projectState.expanded ?? [], showHidden: Boolean(projectState.show_hidden) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings?.project_dir],
  );
  const activeIsSource = isSource(activeDoc?.name);

  /** مشاكل آخر فحص للملف المعروض (ومعه الملف الرئيسي إن كان يستورده)، وعلامات هذا الملف منها. */
  const shownProblems = useMemo(() => {
    const checked = active && problems?.name === active ? problems.items : NO_PROBLEMS;
    return active && runtimeProblems?.name === active ? mergeProblems(runtimeProblems.items, checked) : checked;
  }, [active, problems, runtimeProblems]);
  // تعديل الملف بعد التشغيل يجعل مواضع أخطاء التشغيل قديمة
  useEffect(() => {
    if (runtimeProblems && docs[runtimeProblems.name] && docs[runtimeProblems.name].content !== runtimeProblems.content) setRuntimeProblems(null);
  }, [docs, runtimeProblems]);
  const activeMarkers = useMemo(
    () => (active && shownProblems.length ? markersFor(active, shownProblems) : NO_DIAGNOSTICS),
    [active, shownProblems],
  );

  const hasProject = Boolean(settings?.project_dir);
  const cancelModal = useCallback(() => setModal(null), []);

  return (
    <div className="app-root">
      <div className="app-container">
        <Explorer
          ref={explorerRef}
          projectDir={settings?.project_dir ?? null}
          sourceExt={extension}
          initial={explorerInitial}
          active={active}
          dirty={dirtyNames}
          mainFile={pinnedMain}
          onOpen={(path, pinned) => void selectFile(path, pinned)}
          onRenamed={handleRenamed}
          onRemoved={handleRemoved}
          onRun={runFile}
          onSetMain={setProjectMain}
          onPersist={saveProjectState}
          onDiskChange={handleDiskChange}
          onError={fail}
        />

        <div className="main-content" ref={mainRef}>
          <Header
            fileName={activeDoc?.name ?? ""}
            dirty={activeDoc ? isDirty(activeDoc) : false}
            hasProject={hasProject}
            isRunning={isRunning}
            canFix={tables.info.features.includes("fix")}
            fixing={fixing}
            // «إصلاح الصيغة القديمة» يُبرَز حين في الملف ما يصلحه --fix: منذ 0.8.0 أخطاء تلميحها يذكر --fix (عقد الأدوات)،
            // وقبله تحذيرات الصيغ القديمة
            warnings={shownProblems.filter((p) => p.file === activeDoc?.name
              && ((p.diag.hint ?? "").includes("--fix") || ((tables.info.contract ?? 1) < 2 && p.diag.severity === "warning"))).length}
            onFix={() => void handleFix()}
            onOpenFolder={() => (anyDirty ? setModal({ type: "switch-project" }) : void pickFolder())}
            onNewFile={() => explorerRef.current?.create("file")}
            onSave={handleSave}
            onRun={handleRun}
            onStop={handleStop}
            onSettings={() => setModal({ type: "settings" })}
            onAbout={() => setModal({ type: "about" })}
            onShortcuts={() => setModal({ type: "shortcuts" })}
            terminalHidden={termHidden}
            onToggleTerminal={toggleTerminal}
            onPreset={() => setModal({ type: "preset" })}
            hasPreset={Boolean(activeDoc?.input.trim())}
            isSource={activeIsSource && !activeDoc?.readOnly}
            runTarget={runTargetOf(active)}
            fastRun={releaseSupported ? Boolean(settings?.run_flags?.["--release"]) : null}
            onToggleFastRun={() => void toggleFastRun()}
            canBuild={supportsBuild(tables.info.features)}
            onBuild={() => { const target = runTargetOf(activeRef.current); if (target) setModal({ type: "build", target }); }}
          />

          {notice && <Notice key={notice} text={notice} testId="notice" onClose={() => setNotice(null)} />}

          {env?.error && (
            <Notice key={env.error} text={env.error} kind="notice-setup" testId="meem-problem" startOpen>
              <button className="btn btn-quiet" onClick={() => setModal({ type: "settings" })}>⚙ Settings</button>
              <button className="btn btn-quiet" onClick={() => void invoke("recheck_compiler")} title="Check the compiler again">↻ Retry</button>
            </Notice>
          )}

          {info && <Notice key={info} text={info} kind="notice-info" testId="info" onClose={() => setInfo(null)} />}

          {built && (
            <Notice
              key={built.info.output} kind="notice-built" testId="built" onClose={() => setBuilt(null)}
              text={`✔ Executable built: ${relativeOutput(built.info.output, settings?.project_dir ?? "")} — ${describeBuild(built.info)}`}
            >
              {!built.info.object && (
                <button className="btn btn-run" onClick={() => void runBuilt()} disabled={isRunning} data-testid="run-built" title="Types the output path in the terminal and runs it">
                  ▶ Run output
                </button>
              )}
            </Notice>
          )}

          {!(termMaximized && !termHidden && hasProject) && (
            <Tabs
              tabs={tabItems} active={active}
              onSelect={(name) => void selectFile(name, tabsRef.current.preview !== name)}
              onPin={(name) => void selectFile(name, true)}
              onClose={requestCloseTab}
            />
          )}
          <div className={activeDoc?.readOnly ? "editor-area with-bar" : "editor-area"} hidden={termMaximized && !termHidden && hasProject}>
            {activeDoc ? (
              <>
              {activeDoc.readOnly && (
                <div className="readonly-bar" data-testid="readonly-bar">
                  <span className="readonly-badge" data-testid="readonly-badge">Read-only</span>
                  <span>From the standard library: <bdi>{activeDoc.readOnly.path}</bdi></span>
                </div>
              )}
              <CodeEditor
                ref={editorRef}
                readOnly={Boolean(activeDoc.readOnly)}
                docKey={`${activeDoc.name}#${activeDoc.revision}`}
                value={activeDoc.content}
                savedState={editorStates.current.get(activeDoc.name) ?? null}
                tables={activeIsSource ? tables : EMPTY_TABLES}
                services={moduleServices}
                diagnostics={activeMarkers}
                onChange={(text) => {
                  // التعديل يثبّت تبويب المعاينة
                  if (tabsRef.current.preview === activeDoc.name) applyTabs({ ...tabsRef.current, preview: null });
                  updateDoc(activeDoc.name, { content: text });
                }}
              />
              </>
            ) : (
              <div className="no-file-selected">
                <p>
                  {hasProject
                    ? "Choose a file from the file tree or create a new one"
                    : "Open a project folder first (📂 Open folder)"}
                </p>
              </div>
            )}
          </div>

          {problemsOpen && (
            <ProblemsPanel
              problems={shownProblems}
              activeName={active}
              onOpen={openAt}
              onClose={() => setProblemsOpen(false)}
              height={problemsHeight}
              collapsed={problemsCollapsed}
              onResizeStart={startProblemsDrag}
              onToggleCollapse={() => setProblemsCollapsed((v) => !v)}
            />
          )}

          {hasProject && !termHidden && !termMaximized && (
            <div
              className={`term-splitter ${dragging ? "dragging" : ""}`} role="separator" aria-orientation="horizontal"
              title="Drag to change the terminal height" data-testid="term-splitter" onMouseDown={startDrag}
            />
          )}
          <TerminalPanel
            ref={terminalRef}
            projectDir={settings?.project_dir ?? null}
            fontFamily={settings?.terminal_font ?? null}
            fontSize={settings?.terminal_font_size ?? 0}
            extension={extension}
            onLink={jumpFromTerminal}
            visible={hasProject && !termHidden}
            height={termHeight}
            maximized={termMaximized}
            onToggleMaximize={() => setTermMaximized((m) => !m)}
            onHide={toggleTerminal}
            side="ltr"
          />

        </div>
      </div>

      <StatusBar
        projectDir={settings?.project_dir ?? null}
        env={env}
        status={status}
        // ما تعرضه القائمة نفسها: نتيجة الفحص وأخطاء آخر تشغيل (رمز 3)، فلا «✓ لا أخطاء» والقائمة فيها خطأ تشغيل
        problems={activeDoc && (problems?.name === activeDoc.name || runtimeProblems?.name === activeDoc.name) ? countProblems(shownProblems) : null}
        mainFile={mainFile}
        onToggleProblems={() => setProblemsOpen((v) => !v)}
      />

      {modal?.type === "close-tab" && (
        <Modal
          title="Unsaved changes"
          testId="close-tab-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "Save and close", kind: "primary", testId: "close-tab-save",
              onClick: () => {
                saveDoc(modal.name, false).then((result) => {
                  if (result === "saved") { setModal(null); closeDocs([modal.name]); }
                  else setModal({ type: result, name: modal.name, then: "nothing" });
                }).catch((err) => { setModal(null); fail(err); });
              },
            },
            { label: "Close without saving", kind: "danger", testId: "close-tab-discard", onClick: () => { setModal(null); closeDocs([modal.name]); } },
            { label: "Cancel", testId: "close-tab-cancel", onClick: cancelModal },
          ]}
        >
          <p>"<bdi>{modal.name}</bdi>" has unsaved changes.</p>
        </Modal>
      )}

      {modal?.type === "conflict" && (
        <Modal
          title="The file changed on disk"
          testId="conflict-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "Reload from disk", kind: "primary", testId: "conflict-reload",
              onClick: () => {
                reloadDoc(modal.name).then(cancelModal).catch((err) => { setModal(null); fail(err); });
              },
            },
            {
              label: "Overwrite with the editor's content", kind: "danger", testId: "conflict-overwrite",
              onClick: () => void saveThen(modal.name, modal.then, true),
            },
            { label: "Cancel", testId: "conflict-cancel", onClick: cancelModal },
          ]}
        >
          <p>
            The file "{modal.name}" was changed outside the editor since it was last loaded or saved. Nothing was written to disk
            {modal.then === "run" ? " and the run did not start" : ""}.
          </p>
          <p>"Reload" takes the disk copy and discards the editor's content; "Overwrite" writes the editor's content over the disk copy.</p>
        </Modal>
      )}

      {modal?.type === "exists" && (
        <Modal
          title="A file with this name exists"
          testId="exists-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "Replace the existing file", kind: "danger", testId: "exists-overwrite",
              onClick: () => void saveThen(modal.name, modal.then, true),
            },
            { label: "Cancel", testId: "exists-cancel", onClick: cancelModal },
          ]}
        >
          <p>The project folder has a file named "{modal.name}". Nothing was written. Replace it with the editor's content?</p>
        </Modal>
      )}

      {modal?.type === "crashed" && (
        <Modal
          title="The editor closed unexpectedly"
          testId="crashed-modal"
          onCancel={cancelModal}
          actions={[
            { label: "Open log folder", kind: "primary", testId: "crashed-open-log", onClick: () => void invoke("open_log_dir").catch(fail) },
            { label: "Copy path", testId: "crashed-copy-path", onClick: () => void writeText(modal.logDir).catch(fail) },
            { label: "Close", testId: "crashed-close", onClick: cancelModal },
          ]}
        >
          <p>
            The previous session{modal.since ? <> (started <bdi data-testid="crashed-since">{modal.since.replace("T", " ").replace("Z", " UTC")}</bdi>)</> : null}
            {" "}did not end cleanly: it crashed, was killed, or the machine lost power.
          </p>
          <p>What is known about it was written to the editor's log on this machine only (nothing is sent). Log folder:</p>
          <p><code dir="ltr" data-testid="crashed-log-dir">{modal.logDir}</code></p>
        </Modal>
      )}

      {!modal && recovery.length > 0 && (
        <Modal
          title="Recover unsaved work?"
          testId="recovery-modal"
          onCancel={() => ignoreCopy(recovery[0])}
          actions={[
            { label: "Recover", kind: "primary", testId: "recovery-restore", onClick: () => void restoreCopy(recovery[0]) },
            { label: "Discard", kind: "danger", testId: "recovery-ignore", onClick: () => ignoreCopy(recovery[0]) },
          ]}
        >
          <p>
            "<bdi data-testid="recovery-name">{recovery[0].name}</bdi>" had unsaved changes when the previous session ended,
            copied at <bdi>{recovery[0].saved_at_text.replace("T", " ").replace("Z", " UTC")}</bdi>
            {" "}({formatBytes(recovery[0].bytes)}).
          </p>
          {!recovery[0].exists && <p>The file is no longer in the project; recovering opens it with the copied content, and saving creates it again.</p>}
          {recovery[0].has_input && <p data-testid="recovery-has-input">Its unsaved preset input (.in file) is recovered too.</p>}
          <p>Recover opens the file with these changes without saving them. Discard deletes the copy.{recovery.length > 1 ? ` (more files after it: ${recovery.length - 1})` : ""}</p>
        </Modal>
      )}

      {modal?.type === "close" && (
        <Modal
          title="Unsaved changes"
          testId="close-modal"
          onCancel={cancelModal}
          actions={[
            { label: "Save all and close", kind: "primary", testId: "close-save", onClick: () => void saveAllThenClose() },
            {
              label: "Close without saving", kind: "danger", testId: "close-discard",
              onClick: () => invoke("confirm_close").catch(fail),
            },
            { label: "Cancel", testId: "close-cancel", onClick: cancelModal },
          ]}
        >
          <p>These files have unsaved changes:</p>
          <ul>
            {Object.values(docs).filter(isDirty).map((d) => <li key={d.name}>{d.name}</li>)}
          </ul>
        </Modal>
      )}

      {modal?.type === "switch-project" && (
        <Modal
          title="Unsaved changes"
          onCancel={cancelModal}
          actions={[
            {
              label: "Continue without saving", kind: "danger",
              onClick: () => { setModal(null); void pickFolder(); },
            },
            { label: "Cancel", onClick: cancelModal },
          ]}
        >
          <p>Opening another folder closes the open files, which have unsaved changes. Save them first (Ctrl+S) if you want to keep them.</p>
        </Modal>
      )}

      {modal?.type === "preset" && activeDoc && (
        <Modal
          title={`Preset input — ${activeDoc.name}`}
          testId="preset-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "Save as .in file", kind: "primary", testId: "preset-save",
              disabled: activeDoc.input === activeDoc.savedInput, onClick: () => void savePreset().then(cancelModal),
            },
            { label: "Close", onClick: cancelModal },
          ]}
        >
          <p>When not empty, it is fed to the program when it runs (&lt; file.in), one line per read_line() call.</p>
          <textarea
            className="preset-text" dir="auto" value={activeDoc.input} data-testid="preset-text"
            onChange={(e) => updateDoc(activeDoc.name, { input: e.target.value })}
          />
        </Modal>
      )}

      {modal?.type === "about" && <AboutModal onClose={cancelModal} />}

      {modal?.type === "shortcuts" && (
        <Modal title="Keyboard shortcuts" testId="shortcuts-modal" onCancel={cancelModal} actions={[{ label: "Close", testId: "shortcuts-close", onClick: cancelModal }]}>
          <table className="shortcuts-table">
            <tbody>
              {SHORTCUTS.map(({ group, items }) => [
                <tr key={group}><th colSpan={2} className="shortcuts-group">{group}</th></tr>,
                ...items.map((s) => (
                  <tr key={`${group}-${s.what}`} data-testid="shortcut">
                    <td>{s.keys.map((k, i) => <span key={k}>{i > 0 && " or "}<kbd dir="ltr">{k}</kbd></span>)}</td>
                    <td>{s.what}</td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
          <p className="field-hint">The search panel (Ctrl+F) also replaces, and has match case, regular expression and whole word options.</p>
        </Modal>
      )}

      {modal?.type === "build" && (
        <BuildModal target={modal.target} extension={extension} onBuild={(output, flags) => void startBuild(modal.target, output, flags)} onCancel={cancelModal} />
      )}

      {modal?.type === "settings" && settings && (
        <SettingsModal
          settings={settings}
          env={env}
          onPickFolder={() => { setModal(null); anyDirty ? setModal({ type: "switch-project" }) : void pickFolder(); }}
          onSave={async (next) => {
            try {
              setSettings(await invoke<Settings>("set_settings", { settings: next }));
              setModal(null);
              await refreshEnv();
            } catch (err) {
              fail(err);
            }
          }}
          onCancel={cancelModal}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- نوافذ فرعية

interface SettingsModalProps {
  settings: Settings;
  env: EnvInfo | null;
  onPickFolder: () => void;
  onSave: (next: Settings) => void;
  onCancel: () => void;
}

function SettingsModal({ settings, env, onPickFolder, onSave, onCancel }: SettingsModalProps) {
  const [meemPath, setMeemPath] = useState(settings.meem_path ?? "");
  const [profile, setProfile] = useState(settings.run_profile === "final" ? "final" : "dev");
  const [flags, setFlags] = useState<Record<string, boolean>>(settings.run_flags ?? {});
  const [extraArgs, setExtraArgs] = useState(settings.extra_args ?? "");
  const [shell, setShell] = useState(settings.shell ?? "");
  const [terminalFont, setTerminalFont] = useState(settings.terminal_font ?? "");
  const [terminalSize, setTerminalSize] = useState(String(settings.terminal_font_size || ""));
  /** خيارات المجمّع الحالي: تُسأل عنها كل مرة تُفتح الإعدادات (null = لم تصل بعد). */
  const [options, setOptions] = useState<CompilerOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  /** وصف ‎--cpu=native‎ إن أعلنه المجمّع (خيار بناء دائم)، وإلا null. */
  const [cpuNative, setCpuNative] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    invoke<RunOptions>("compiler_options")
      .then((r) => { if (alive) { setOptions(r.options); setCpuNative(r.cpu_native ?? null); } })
      .catch((err) => alive && (setOptions([]), setOptionsError(String(err))));
    return () => { alive = false; };
  }, []);

  const isOn = (o: CompilerOption) => (o.dev_only && profile === "final" ? false : flags[o.flag] ?? o.default_on);
  const releaseOn = Boolean(options?.some((o) => o.flag === "--release" && isOn(o)));
  const excludedByRelease = (o: CompilerOption) => releaseOn && (o.flag === "--debug" || o.flag === "--debug-mem");

  return (
    <Modal
      title="Settings"
      testId="settings-modal"
      onCancel={onCancel}
      actions={[
        {
          label: "Save", kind: "primary", testId: "settings-save", 
          onClick: () => onSave({
            ...settings, meem_path: meemPath.trim() || null,
            run_profile: profile, run_flags: flags, extra_args: extraArgs.trim(),
            shell: shell.trim() || null, terminal_font: terminalFont.trim() || null,
            terminal_font_size: Math.min(40, Math.max(0, Math.round(Number(terminalSize)) || 0)),
          }),
        },
        { label: "Cancel", onClick: onCancel },
      ]}
    >
      <label className="field-label">Project folder:</label>
      <div className="field-row">
        <span className="field-static" dir="ltr">{settings.project_dir ?? "—"}</span>
        <button className="btn btn-quiet" onClick={onPickFolder}>📂 Change</button>
      </div>

      <label className="field-label" htmlFor="set-profile">Run mode:</label>
      <select
        id="set-profile" className="field-input" value={profile}
        onChange={(e) => setProfile(e.target.value)} data-testid="settings-profile"
      >
        <option value="dev">Development (with the checking options the compiler supports)</option>
        <option value="final">Final (without development options)</option>
      </select>

      <label className="field-label">Compiler options when running:</label>
      <div className="option-list" data-testid="settings-options">
        {options === null && <p className="field-hint">Asking the compiler for its options…</p>}
        {options?.length === 0 && (
          <p className="field-hint">{optionsError ?? "The compiler for this project declares no run options."}</p>
        )}
        {options?.map((o) => (
          <label key={o.flag} className="option-item" title={o.description}>
            <input
              type="checkbox" checked={isOn(o)} disabled={o.dev_only && profile === "final"}
              onChange={(e) => setFlags((prev) => ({ ...prev, [o.flag]: e.target.checked }))}
              data-testid={`settings-flag-${o.flag}`}
            />
            <code dir="ltr">{o.flag}</code>
            <span className="option-text">
              {o.description}
              {o.dev_only && (profile === "final" ? " — not passed in final mode" : o.default_on ? " — development option, on by default" : " — development option")}
              {excludedByRelease(o) && " — not passed with --release (they do not combine)"}
            </span>
          </label>
        ))}
      </div>
      <p className="field-hint">The list comes from the compiler itself (--list-options); a new option appears here automatically.</p>

      {cpuNative !== null && (
        <>
          <label className="field-label">When building (🔨):</label>
          <div className="option-list" data-testid="settings-build-options">
            <label className="option-item" title={cpuNative}>
              <input
                type="checkbox" checked={Boolean(flags[CPU_NATIVE_FLAG])} data-testid={`settings-build-flag-${CPU_NATIVE_FLAG}`}
                onChange={(e) => setFlags((prev) => ({ ...prev, [CPU_NATIVE_FLAG]: e.target.checked }))}
              />
              <code dir="ltr">{CPU_NATIVE_FLAG}</code>
              <span className="option-text">
                {cpuNative} — note: the output may not run on another machine (an older or different processor); do not enable it for a file you distribute.
              </span>
            </label>
          </div>
        </>
      )}

      <label className="field-label" htmlFor="set-extra">Extra arguments (appended to the run command as they are):</label>
      <input
        id="set-extra" className="field-input" dir="ltr" value={extraArgs}
        onChange={(e) => setExtraArgs(e.target.value)} placeholder="--option-name ..." data-testid="settings-extra"
      />

      <label className="field-label" htmlFor="set-shell">Terminal shell (empty = $SHELL; applies to new terminals):</label>
      <input
        id="set-shell" className="field-input" dir="ltr" value={shell} placeholder="/bin/bash"
        onChange={(e) => setShell(e.target.value)} data-testid="settings-shell"
      />
      <label className="field-label" htmlFor="set-term-font">Terminal font (a font list; empty = the default) and size:</label>
      <div className="field-row">
        <input
          id="set-term-font" className="field-input" dir="ltr" value={terminalFont} placeholder={DEFAULT_TERMINAL_FONT}
          onChange={(e) => setTerminalFont(e.target.value)} data-testid="settings-term-font"
        />
        <input
          className="field-input field-narrow" dir="ltr" inputMode="numeric" value={terminalSize}
          placeholder={String(DEFAULT_TERMINAL_FONT_SIZE)} onChange={(e) => setTerminalSize(e.target.value)} data-testid="settings-term-size"
        />
      </div>
      <p className="field-hint">The terminal needs a monospace font, such as DejaVu Sans Mono.</p>
      <p className="field-hint" data-testid="settings-ui-font">
        Interface and editor font: Cairo, bundled with the editor (never downloaded), under the SIL Open Font License 1.1; its text is in About.
      </p>

      <label className="field-label" htmlFor="set-meem">Custom compiler, for development (path to a meem executable; empty = the bundled compiler):</label>
      <input
        id="set-meem" className="field-input" dir="ltr" value={meemPath} data-testid="settings-meem"
        onChange={(e) => setMeemPath(e.target.value)} placeholder="Empty: the bundled compiler"
      />
      <p className="field-hint">
        {env?.checking
          ? "Checking the compiler…"
          : env?.ok
            ? `In use: ${env.source === "custom" ? "the custom compiler" : "the bundled compiler"}, meem ${env.version} (tools contract ${env.contract}) — ${env.meem}`
            : "The current compiler does not work; the message at the top of the window explains why."}
      </p>
    </Modal>
  );
}

const ORIGIN_LABEL: Record<string, string> = { env: " (development copy: from MEEM_BUNDLE)", pinned: " (development copy: from ../.bundles)", resources: "" };

interface Component { name: string; version: string; license: string; kind: "npm" | "rust" | "font"; url: string; texts: string[] }
interface ThirdParty { generated: string; components: Component[]; texts: Record<string, string> }
/** المكوّنات التي تُبرز أولاً في القائمة. */
const MAIN_COMPONENTS = ["Cairo (font)", "tauri", "wry", "tao", "react", "react-dom", "@codemirror/view", "@codemirror/state", "@codemirror/language", "@tauri-apps/api", "alacritty_terminal", "portable-pty", "notify", "trash"];

/** رخص مكوّنات المحرر نفسه (Tauri، React، CodeMirror، وحزم Rust و npm التي تدخل التطبيق): تُحمَّل عند الطلب. */
function EditorLicenses() {
  const [data, setData] = useState<ThirdParty | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<Component | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/third-party-licenses.json")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d: ThirdParty) => alive && setData(d))
      .catch((err) => alive && setError(`Could not load the licenses of the editor's components (generated by npm run licenses): ${err}`));
    return () => { alive = false; };
  }, []);

  const shown = useMemo(() => {
    if (!data) return [];
    const needle = filter.trim().toLowerCase();
    const rank = (c: Component) => { const i = MAIN_COMPONENTS.indexOf(c.name); return i < 0 ? MAIN_COMPONENTS.length : i; };
    return data.components
      .filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.license.toLowerCase().includes(needle))
      .sort((a, b) => rank(a) - rank(b));
  }, [data, filter]);

  return (
    <>
      <h4 className="about-heading">Licenses of the editor's components</h4>
      {error && <p className="field-error">{error}</p>}
      {data && (
        <>
          <p className="field-hint" data-testid="about-components-count">
            {data.components.filter((c) => c.kind === "rust").length} Rust crates and {data.components.filter((c) => c.kind === "npm").length} npm packages go into the application
            (Tauri, React, CodeMirror and others), and the Cairo font bundled with the editor (OFL 1.1; never fetched from the network). Click
            a component for its license text as shipped in its package.
          </p>
          <input
            className="field-input" dir="ltr" value={filter} placeholder="Search by component or license…" spellCheck={false}
            onChange={(e) => setFilter(e.target.value)} data-testid="about-components-filter"
          />
          <div className="about-components" data-testid="about-components">
            {shown.map((c) => (
              <button
                key={`${c.kind}:${c.name}@${c.version}`} dir="ltr" data-testid={`component-${c.name}`}
                className={`about-component ${picked === c ? "active" : ""}`} onClick={() => setPicked(picked === c ? null : c)}
              >
                <span className="about-component-name">{c.name}</span> <span className="about-component-version">{c.version}</span>
                <span className="about-component-license">{c.license}</span>
              </button>
            ))}
          </div>
          {picked && (
            <pre className="about-notice about-license" dir="ltr" data-testid="about-component-license">
              {`${picked.name} ${picked.version} — ${picked.license}${picked.url ? `\n${picked.url}` : ""}\n\n`}
              {picked.texts.length
                ? picked.texts.map((key) => data.texts[key]).join("\n\n────────────────────\n\n")
                : "(This component's package has no license file; its declared license is above.)"}
            </pre>
          )}
        </>
      )}
    </>
  );
}

/** «حول»: إصدار المحرر، المجمّع المستعمل الآن وإصداره، ورخص المكوّنات المضمَّنة معه (من NOTICE الذي تسلّمه حزمته). */
function AboutModal({ onClose }: { onClose: () => void }) {
  const [about, setAbout] = useState<About | null>(null);
  const [license, setLicense] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    invoke<About>("about_info").then((a) => alive && setAbout(a)).catch((err) => alive && setError(String(err)));
    return () => { alive = false; };
  }, []);

  const compiler = about?.compiler;
  const bundle = about?.bundle ?? null;
  const field = (key: string) => (bundle && bundle[key] !== undefined ? String(bundle[key]) : "");
  return (
    <Modal title="About Meem Editor" testId="about-modal" onCancel={onClose} actions={[{ label: "Close", testId: "about-close", onClick: onClose }]}>
      {error && <p className="field-error">{error}</p>}
      {about && compiler && (
        <div className="about">
          <table className="about-table">
            <tbody>
              <tr><th>Editor</th><td dir="ltr" data-testid="about-editor">{about.editor_version}</td></tr>
              <tr>
                <th>Compiler in use</th>
                <td data-testid="about-compiler">
                  {compiler.checking ? "Checking…" : (
                    <>
                      <span dir="ltr">meem {compiler.build || compiler.version || "?"}</span> — {compiler.source === "custom" ? "custom compiler from the settings" : `bundled with the editor${ORIGIN_LABEL[compiler.origin] ?? ""}`}
                      {compiler.ok ? " · working" : " · not working"}
                    </>
                  )}
                </td>
              </tr>
              <tr><th>Path</th><td dir="ltr" className="about-path">{compiler.meem || "—"}</td></tr>
              <tr><th>Bundle the editor was built with</th><td dir="ltr">meem {compiler.pinned_version} · contract {compiler.supported_contract}</td></tr>
              {compiler.self_test && <tr><th>Self-check</th><td>{compiler.self_test}</td></tr>}
              {bundle && (
                <tr>
                  <th>Bundle information</th>
                  <td dir="ltr" data-testid="about-bundle">
                    {field("platform")} · Python {field("python")} · llvmlite {field("llvmlite")} · commit {field("commit").slice(0, 8)}
                    {field("dirty") === "true" ? " (dirty)" : ""} · {field("built")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          <h4 className="about-heading">Meem License</h4>
          {about.license
            ? <pre className="about-notice about-meem-license" data-testid="about-meem-license">{about.license}</pre>
            : <p className="field-hint">The license text is missing from the bundled compiler (LICENSE).</p>}
          <p className="field-hint">Shown above: the English translation (LICENSE.en). The Arabic text in LICENSE is the authoritative one. Both files are also in /usr/share/doc/meem-editor/ after installing.</p>
          <h4 className="about-heading">Licenses of the components bundled with the compiler</h4>
          {about.notice
            ? <pre className="about-notice" dir="auto" data-testid="about-notice">{about.notice}</pre>
            : <p className="field-hint">This compiler ships no NOTICE file (a custom compiler, not a bundle).</p>}
          {about.licenses.length > 0 && (
            <div className="about-licenses" data-testid="about-licenses">
              {about.licenses.map((name) => (
                <button
                  key={name} className={`btn btn-quiet ${license?.name === name ? "active" : ""}`} dir="ltr"
                  onClick={() => invoke<string>("about_license", { name }).then((text) => setLicense({ name, text })).catch((err) => setError(String(err)))}
                >{name}</button>
              ))}
            </div>
          )}
          {license && <pre className="about-notice about-license" dir="ltr" data-testid="about-license">{license.text}</pre>}
          <EditorLicenses />
        </div>
      )}
    </Modal>
  );
}

/** نافذة «بناء»: اسم الملف الناتج (الافتراضي بجوار المصدر باسمه بلا امتداد) وخيارات البناء التي يعلنها المجمّع. */
function BuildModal({ target, extension, onBuild, onCancel }: {
  target: string; extension: string; onBuild: (output: string, flags: string[]) => void; onCancel: () => void;
}) {
  const fallback = defaultOutput(target, extension);
  const [output, setOutput] = useState(fallback);
  const [options, setOptions] = useState<CompilerOption[]>([]);
  const [flags, setFlags] = useState<Record<string, boolean>>({});
  // «محسّن»: وصفه من المجمّع إن أعلن build-o0 أو build-opt، وإلا null فلا يُعرض. مع build-o0 (منذ 0.6.0) البناء
  // محسَّن افتراضياً فالخيار مفعّل وإلغاؤه يمرّر ‎-O0‎؛ ومع build-opt وحدها غير مفعّل وتفعيله يمرّر ‎-O‎.
  const [optimizeHint, setOptimizeHint] = useState<string | null>(null);
  const [optimizeDefault, setOptimizeDefault] = useState(false);
  const [optimize, setOptimize] = useState(false);
  // ‎--cpu=native‎ مفعّل في الإعدادات ويعلنه المجمّع: يُذكر هنا لأنه يغيّر أين يعمل الناتج
  const [nativeCpu, setNativeCpu] = useState(false);
  const problem = outputProblem(output, target, extension);

  useEffect(() => {
    let alive = true;
    invoke<RunOptions>("compiler_options").then((r) => {
      if (!alive) return;
      setOptions(r.build_options ?? []);
      setOptimizeHint(r.optimize ?? null);
      setOptimizeDefault(Boolean(r.optimize_default));
      setOptimize(Boolean(r.optimize_default));
      if (r.cpu_native) {
        invoke<Settings>("get_settings").then((s) => alive && setNativeCpu(Boolean(s.run_flags?.[CPU_NATIVE_FLAG]))).catch(() => undefined);
      }
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const build = () => {
    if (problem) return;
    const chosen = options.filter((o) => flags[o.flag]).map((o) => o.flag);
    const level = optimizeHint === null ? [] : optimizeDefault ? (optimize ? [] : [OPTIMIZE_OFF_FLAG]) : (optimize ? [OPTIMIZE_FLAG] : []);
    onBuild(output.trim() === fallback ? "" : output, [...level, ...chosen]);
  };
  return (
    <Modal
      title={`Build an executable — ${target}`} testId="build-modal" onCancel={onCancel}
      actions={[
        { label: "🔨 Build", kind: "primary", testId: "build-confirm", disabled: Boolean(problem), onClick: build },
        { label: "Cancel", onClick: onCancel },
      ]}
    >
      <p className="field-hint">A standalone file that runs without Meem or Python. The file is saved first, and build errors appear in the problems list.</p>
      <label className="field-label" htmlFor="build-output">Output file name (a path relative to the project):</label>
      <input
        id="build-output" className="field-input" dir="auto" autoFocus value={output} spellCheck={false} data-testid="build-output"
        onChange={(e) => setOutput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") build(); }}
      />
      {problem && <p className="field-error" data-testid="build-output-error">{problem}</p>}
      {optimizeHint !== null && (
        <label className="option-item" title={optimizeHint} data-testid="build-optimize-row">
          <input type="checkbox" checked={optimize} data-testid="build-optimize" onChange={(e) => setOptimize(e.target.checked)} />
          <strong>Optimized</strong>
          {optimizeDefault ? (
            <span className="option-text">
              The build is optimized by default (O2). Clear it to build without optimization (<code>{OPTIMIZE_OFF_FLAG}</code>): {optimizeHint}
            </span>
          ) : (
            <>
              <code dir="ltr">{OPTIMIZE_FLAG}</code>
              <span className="option-text">{optimizeHint}</span>
            </>
          )}
        </label>
      )}
      {nativeCpu && (
        <p className="field-hint" data-testid="build-native-cpu">
          Built for this machine's processor (<code>{CPU_NATIVE_FLAG}</code> from the settings): the output may not run on another machine.
        </p>
      )}
      {options.length > 0 && (
        <>
          <label className="field-label">Build options:</label>
          <div className="option-list" data-testid="build-options">
            {options.map((o) => (
              <label key={o.flag} className="option-item" title={o.description}>
                <input
                  type="checkbox" checked={Boolean(flags[o.flag])} data-testid={`build-flag-${o.flag}`}
                  onChange={(e) => setFlags((prev) => ({ ...prev, [o.flag]: e.target.checked }))}
                />
                <code dir="ltr">{o.flag}</code>
                <span className="option-text">{o.description}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

/** حجم بالبايت بوحدة مقروءة (بايت، ك.ب، م.ب). */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
