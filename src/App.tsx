import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Header } from "./components/Header";
import { CodeEditor, CodeEditorHandle } from "./components/CodeEditor";
import { Sidebar, SidebarItem } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Modal } from "./components/Modal";
import {
  CompilerOption, Doc, EnvInfo, FileEntry, FixResult, LoadedFile, RunOptions, RunStatus, SOURCE_EXT, SaveResult, Settings,
  isDirty, validateFileName,
} from "./types";
import { EMPTY_LANGUAGE, LanguageInfo, LanguageTables, buildTables } from "./language/info";
import { CheckResult, CompilerDiagnostic } from "./language/diagnostics";
import { Problem, buildProblems, countProblems, dirOf, markersFor, mergeProblems, projectName, resolvePath } from "./language/problems";
import { ModuleCandidate, ModuleInfo, ModuleServices } from "./language/assist";
import { ProblemsPanel } from "./components/ProblemsPanel";
import { DEFAULT_TERMINAL_FONT, DEFAULT_TERMINAL_FONT_SIZE, TerminalPanel, TerminalPanelHandle } from "./terminal/TerminalPanel";
import { shellQuote } from "./terminal/keys";
import { TERMINAL_HEIGHT, clampTerminalHeight } from "./terminal/layout";
import "./styles/editor.css";

const IDLE: RunStatus = { kind: "idle", label: "جاهز" };

/** مدة التوقف عن الكتابة قبل الفحص التلقائي (ms). */
const CHECK_DELAY_MS = 1000;
const NO_DIAGNOSTICS: CompilerDiagnostic[] = [];
const NO_PROBLEMS: Problem[] = [];
const EMPTY_TABLES = buildTables(EMPTY_LANGUAGE);

/** ما يُنفَّذ بعد نجاح الحفظ. */
type AfterSave = "nothing" | "run";

type ModalState =
  | { type: "new-file" }
  | { type: "conflict"; name: string; then: AfterSave }
  | { type: "exists"; name: string; then: AfterSave }
  | { type: "close" }
  | { type: "switch-project" }
  | { type: "settings" }
  | { type: "preset" };

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  const [active, setActive] = useState<string | null>(null);
  const [status, setStatus] = useState<RunStatus>(IDLE);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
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
  const [problemsOpen, setProblemsOpen] = useState(false);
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
  const pendingJump = useRef<{ name: string; line: number; column: number } | null>(null);
  const supportsCheck = tables.info.features.includes("check") && tables.info.features.includes("stdin");
  supportsCheckRef.current = supportsCheck;

  const isRunning = status.kind === "running";
  const activeDoc = active ? docs[active] : undefined;
  const anyDirty = useMemo(() => Object.values(docs).some(isDirty), [docs]);

  const fail = (err: unknown) => setNotice(typeof err === "string" ? err : String((err as Error)?.message ?? err));

  const updateDoc = useCallback((name: string, patch: Partial<Doc>) => {
    setDocs((prev) => (prev[name] ? { ...prev, [name]: { ...prev[name], ...patch } } : prev));
  }, []);

  // ------------------------------------------------------- المشروع والبيئة

  // وصف اللغة يُطلب من المجمّع مع معلومات البيئة: عند الإقلاع وعند تغيير المشروع أو المفسّر
  const refreshEnv = useCallback(async () => {
    setEnv(null);
    let found: EnvInfo | null = null;
    try {
      found = await invoke<EnvInfo>("env_info");
      setEnv(found);
    } catch (err) {
      fail(err);
    }
    if (!found?.ok) {
      setTables(EMPTY_TABLES);          // بلا مجمّع متوافق: تحرير نصي فقط، والرسالة في الشريط تشرح
      return;
    }
    try {
      setTables(buildTables(await invoke<LanguageInfo>("language_info")));
    } catch (err) {
      setTables(EMPTY_TABLES);
      fail(`تعذّر جلب وصف اللغة من المجمّع، فالتلوين والإكمال محدودان: ${err}`);
    }
  }, []);

  const refreshFiles = useCallback(async () => {
    try {
      setFiles(await invoke<FileEntry[]>("list_files"));
    } catch (err) {
      setFiles([]);
      fail(err);
    }
  }, []);

  const loadProject = useCallback(async (next: Settings) => {
    setSettings(next);
    setTermHeight(next.terminal_height || TERMINAL_HEIGHT);
    setTermHidden(Boolean(next.terminal_hidden));
    setDocs({});
    setActive(null);
    editorStates.current.clear();
    if (next.project_dir) {
      await refreshFiles();
      await refreshEnv();
    } else {
      setFiles([]);
      setEnv(null);
      setTables(EMPTY_TABLES);
    }
    setProblems(null);
    setMainFile(null);
    contextOf.current.clear();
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

  useEffect(() => {
    invoke<Settings>("get_settings").then(loadProject).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------- الملفات

  const snapshotActive = () => {
    const name = activeRef.current;
    const snap = editorRef.current?.snapshot();
    if (name && snap) editorStates.current.set(name, snap);
  };

  const selectFile = async (name: string) => {
    if (name === activeRef.current) return;
    try {
      if (!docsRef.current[name]) {
        const f = await invoke<LoadedFile>("read_file", { name });
        const input = f.input ?? "";
        setDocs((prev) => ({
          ...prev,
          [name]: {
            name, content: f.content, saved: f.content, stamp: f.stamp, replaceExisting: false,
            input, savedInput: input, revision: 0,
          },
        }));
      }
      snapshotActive();
      setActive(name);
    } catch (err) {
      fail(err);
    }
  };

  const createFile = (name: string, replaceExisting: boolean) => {
    snapshotActive();
    editorStates.current.delete(name);
    setDocs((prev) => ({
      ...prev,
      [name]: {
        name, content: "", saved: "", stamp: null, replaceExisting, input: "", savedInput: "",
        revision: (prev[name]?.revision ?? -1) + 1,
      },
    }));
    setActive(name);
    setModal(null);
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
    if (!doc) return "saved";
    const content = doc.content;
    const res = await invoke<SaveResult>("save_file", {
      name, content, expectedStamp: doc.stamp, force: force || doc.replaceExisting,
    });
    if (res.status === "saved") {
      updateDoc(name, { saved: content, stamp: res.stamp, replaceExisting: false });
      if (doc.stamp === null) await refreshFiles();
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
      const { command, args } = await invoke<{ command: string; args: string[] }>("run_command", { name });
      const words = [command, name, ...args].map(shellQuote);
      // الإدخال الجاهز (ملف اسم.in بجوار الملف): يُوجَّه إلى البرنامج كما في الطرفية
      if (doc && doc.input.trim() !== "") {
        if (doc.input !== doc.savedInput) {
          await invoke("save_input", { name, content: doc.input });
          updateDoc(name, { savedInput: doc.input });
        }
        words.push("<", shellQuote(name.slice(0, -SOURCE_EXT.length) + ".in"));
      }
      // التشغيل يقرأ الملفات المستوردة من القرص: ما لم يُحفظ منها لا يراه البرنامج
      const unsaved = unsavedExcept(name).map((d) => d.name);
      if (unsaved.length) setInfo(`⚠ ملفات مفتوحة فيها تعديلات غير محفوظة لا يراها التشغيل: ${unsaved.join("، ")}`);
      setMainFile(name);
      if (termHiddenRef.current) toggleTerminal();           // الطرفية هي وسيلة التشغيل الوحيدة: تُظهَر
      const terminal = await terminalRef.current!.runCommand(words.join(" "), "تشغيل");
      const started = Date.now();
      run.current.terminal = terminal;
      setStatus({ kind: "running", label: `⏳ يعمل: ${name}` });
      // انتهى حين تعود الطرفية إلى سطر الصدفة (لا برنامج في واجهتها)
      window.clearInterval(run.current.timer);
      let quiet = 0;
      run.current.timer = window.setInterval(async () => {
        const busy = await invoke<boolean>("term_busy", { id: terminal }).catch(() => false);
        quiet = busy ? 0 : quiet + 1;
        if (quiet >= 2 && run.current.terminal === terminal) {
          window.clearInterval(run.current.timer);
          run.current.terminal = null;
          setStatus({ kind: "finished", label: `■ انتهى التشغيل: ${name} · ${((Date.now() - started) / 1000).toFixed(1)} ث` });
        }
      }, 150);
    } catch (err) {
      fail(err);
      setStatus({ kind: "failed", label: "❌ تعذّر بدء التشغيل" });
    }
  };

  const saveThen = async (name: string, then: AfterSave, force = false) => {
    try {
      const result = await saveDoc(name, force);
      if (result === "saved") {
        setModal(null);
        if (then === "run") await startRun(name);
      } else {
        setModal({ type: result, name, then });
      }
    } catch (err) {
      setModal(null);
      fail(err);
    }
  };

  const handleSave = () => {
    if (activeRef.current) void saveThen(activeRef.current, "nothing");
  };

  // «تشغيل» = حفظ ثم تشغيل؛ الحفظ يتحقق أولاً أن الملف لم يتغير على القرص
  const handleRun = () => {
    if (activeRef.current && !isRunning) void saveThen(activeRef.current, "run");
  };

  // «إصلاح الصيغة القديمة»: المجمّع يصحّح نسخة مؤقتة من نص المحرر، والناتج يُطبَّق على المحرر
  // كتعديل واحد (Ctrl+Z يلغيه). الملف على القرص لا يُمسّ؛ يبقى «غير محفوظ» حتى يحفظه المستخدم.
  const handleFix = async () => {
    const name = activeRef.current;
    const view = editorRef.current?.view();
    if (!name || !view || fixing) return;
    const content = view.state.doc.toString();
    setFixing(true);
    try {
      const result = await invoke<FixResult>("fix_code", { name, content, others: unsavedExcept(name) });
      const report = result.report.trim();
      let outcome: string;
      if (result.fixed === null) {
        outcome = "لم يتغير شيء في المحرر.";
      } else if (activeRef.current !== name || editorRef.current?.view()?.state.doc.toString() !== content) {
        outcome = "تغيّر النص أثناء الإصلاح فلم يُطبَّق؛ أعد المحاولة.";
      } else if (editorRef.current!.applyFix(result.fixed)) {
        outcome = "طُبّق الإصلاح على المحرر: Ctrl+Z يتراجع عنه، والملف على القرص لم يتغير حتى تحفظ.";
      } else {
        outcome = "الناتج يطابق ما في المحرر.";
      }
      // التقرير (ما أُصلح وما تُرك، أو الأخطاء التي منعت الإصلاح) يُعرض في لوحة المخرجات
      setInfo(`🛠 إصلاح الصيغة القديمة — ${name}\n${report ? report + "\n" : ""}${outcome}`);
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
        fail("احفظ الملف أولاً قبل حفظ ملف الإدخال");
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

  // الفحص أثناء الكتابة: بعد توقف ثانية يُفحص محتوى المحرر (دون حفظ ولا تنفيذ) وتُحدَّث العلامات
  const checkName = activeDoc?.name ?? null;
  const checkContent = activeDoc?.content ?? "";
  // الفحص يتبع خيار --strict: تغييره في الإعدادات يعيد الفحص
  const strictCheck = Boolean(settings?.run_flags?.["--strict"]);
  const extension = tables.info.file_extension ?? SOURCE_EXT;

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
          console.warn(`تعذّر فحص الملف الرئيسي ${main}:`, err);      // حُذف أو تعذّرت قراءته: يكفي فحص الملف نفسه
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
        console.warn("تعذّر الفحص:", err);
      }
    }, CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkName, checkContent, supportsCheck, strictCheck, mainFile, extension]);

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
    if (!name) return setNotice(`الملف ${file} خارج مجلد المشروع فلا يُفتح في المحرر.`);
    openAt(name, line, column);
  };

  useEffect(() => {
    const jump = pendingJump.current;
    if (jump && jump.name === active) {
      pendingJump.current = null;
      window.setTimeout(() => editorRef.current?.jumpTo(jump.line, jump.column), 80);
    }
  }, [active]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (p: Promise<() => void>) =>
      p.then((un) => (disposed ? un() : unlisteners.push(un)));

    track(listen("close-requested", () => setModal({ type: "close" })));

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+` (المفتاح نفسه أياً كان التخطيط): إظهار الطرفية أو إخفاؤها
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "Backquote") {
        e.preventDefault();
        e.stopPropagation();
        toggleTerminal();
        return;
      }
      // داخل الطرفية Ctrl+S للبرنامج الجاري فيها لا للمحرر
      if ((e.target as HTMLElement | null)?.closest?.(".tbox")) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSave();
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
        view: () => editorRef.current?.view() ?? null,
        tables: () => tables,
        problems: () => problems,
      };
    }
  }, [openProjectDir, tables, problems]);

  // ---------------------------------------------------------------- العرض

  const sidebarItems: SidebarItem[] = useMemo(() => {
    const byName = new Map<string, SidebarItem>();
    for (const f of files) byName.set(f.name, { name: f.name, hasInput: f.has_input, dirty: false });
    for (const doc of Object.values(docs)) {
      const item = byName.get(doc.name) ?? { name: doc.name, hasInput: false, dirty: false };
      byName.set(doc.name, { ...item, dirty: isDirty(doc) });
    }
    return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }, [files, docs]);

  /** مشاكل آخر فحص للملف المعروض (ومعه الملف الرئيسي إن كان يستورده)، وعلامات هذا الملف منها. */
  const shownProblems = useMemo(
    () => (active && problems?.name === active ? problems.items : NO_PROBLEMS),
    [active, problems],
  );
  const activeMarkers = useMemo(
    () => (active && shownProblems.length ? markersFor(active, shownProblems) : NO_DIAGNOSTICS),
    [active, shownProblems],
  );

  const hasProject = Boolean(settings?.project_dir);
  const cancelModal = useCallback(() => setModal(null), []);

  return (
    <div className="app-root">
      <div className="app-container">
        <Sidebar
          items={sidebarItems}
          activeName={active}
          hasProject={hasProject}
          onSelect={(name) => void selectFile(name)}
          onNewFile={() => setModal({ type: "new-file" })}
        />

        <div className="main-content" ref={mainRef}>
          <Header
            fileName={activeDoc?.name ?? ""}
            dirty={activeDoc ? isDirty(activeDoc) : false}
            hasProject={hasProject}
            isRunning={isRunning}
            canFix={tables.info.features.includes("fix")}
            fixing={fixing}
            warnings={shownProblems.filter((p) => p.file === activeDoc?.name && p.diag.severity === "warning").length}
            onFix={() => void handleFix()}
            onOpenFolder={() => (anyDirty ? setModal({ type: "switch-project" }) : void pickFolder())}
            onNewFile={() => setModal({ type: "new-file" })}
            onSave={handleSave}
            onRun={handleRun}
            onStop={handleStop}
            onSettings={() => setModal({ type: "settings" })}
            terminalHidden={termHidden}
            onToggleTerminal={toggleTerminal}
            onPreset={() => setModal({ type: "preset" })}
            hasPreset={Boolean(activeDoc?.input.trim())}
          />

          {notice && (
            <div className="notice" data-testid="notice">
              <span>{notice}</span>
              <button className="terminal-close" onClick={() => setNotice(null)}>✕</button>
            </div>
          )}

          {env?.error && (
            <div className="notice notice-setup" data-testid="meem-problem">
              <span>{env.error}</span>
              <button className="btn btn-quiet" onClick={() => setModal({ type: "settings" })}>⚙ الإعدادات</button>
              <button className="btn btn-quiet" onClick={() => void refreshEnv()} title="أعد البحث عن المجمّع">↻ أعد المحاولة</button>
            </div>
          )}

          {info && (
            <div className="notice notice-info" data-testid="info">
              <span>{info}</span>
              <button className="terminal-close" onClick={() => setInfo(null)}>✕</button>
            </div>
          )}

          <div className="editor-area" hidden={termMaximized && !termHidden && hasProject}>
            {activeDoc ? (
              <CodeEditor
                ref={editorRef}
                docKey={`${activeDoc.name}#${activeDoc.revision}`}
                value={activeDoc.content}
                savedState={editorStates.current.get(activeDoc.name) ?? null}
                tables={tables}
                services={moduleServices}
                diagnostics={activeMarkers}
                onChange={(text) => updateDoc(activeDoc.name, { content: text })}
              />
            ) : (
              <div className="no-file-selected">
                <p>
                  {hasProject
                    ? "اختر ملفاً من القائمة الجانبية أو أنشئ ملفاً جديداً"
                    : "افتح مجلد المشروع أولاً (📂 فتح مجلد)"}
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
            />
          )}

          {hasProject && !termHidden && !termMaximized && (
            <div
              className={`term-splitter ${dragging ? "dragging" : ""}`} role="separator" aria-orientation="horizontal"
              title="اسحب لتغيير ارتفاع الطرفية" data-testid="term-splitter" onMouseDown={startDrag}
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
            side={settings?.terminal_side === "ltr" ? "ltr" : "rtl"}
          />

        </div>
      </div>

      <StatusBar
        projectDir={settings?.project_dir ?? null}
        env={env}
        status={status}
        problems={activeDoc && problems?.name === activeDoc.name ? countProblems(problems.items) : null}
        mainFile={mainFile}
        onToggleProblems={() => setProblemsOpen((v) => !v)}
      />

      {modal?.type === "new-file" && (
        <NewFileModal
          existing={sidebarItems.map((i) => i.name)}
          onCreate={createFile}
          onOpenExisting={(name) => {
            setModal(null);
            void selectFile(name);
          }}
          onCancel={cancelModal}
        />
      )}

      {modal?.type === "conflict" && (
        <Modal
          title="الملف تغيّر على القرص"
          testId="conflict-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "إعادة تحميل من القرص", kind: "primary", testId: "conflict-reload",
              onClick: () => {
                reloadDoc(modal.name).then(cancelModal).catch((err) => { setModal(null); fail(err); });
              },
            },
            {
              label: "استبدال بما في المحرر", kind: "danger", testId: "conflict-overwrite",
              onClick: () => void saveThen(modal.name, modal.then, true),
            },
            { label: "إلغاء", testId: "conflict-cancel", onClick: cancelModal },
          ]}
        >
          <p>
            الملف «{modal.name}» عُدّل من خارج المحرر منذ آخر تحميل أو حفظ. لم يُكتب شيء على القرص
            {modal.then === "run" ? " ولم يبدأ التشغيل" : ""}.
          </p>
          <p>«إعادة تحميل» تأخذ نسخة القرص وتتجاهل ما في المحرر؛ «استبدال» يكتب ما في المحرر فوق نسخة القرص.</p>
        </Modal>
      )}

      {modal?.type === "exists" && (
        <Modal
          title="يوجد ملف بهذا الاسم"
          testId="exists-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "استبدال الملف الموجود", kind: "danger", testId: "exists-overwrite",
              onClick: () => void saveThen(modal.name, modal.then, true),
            },
            { label: "إلغاء", testId: "exists-cancel", onClick: cancelModal },
          ]}
        >
          <p>في مجلد المشروع ملف باسم «{modal.name}». لم يُكتب شيء. هل تريد استبداله بمحتوى المحرر؟</p>
        </Modal>
      )}

      {modal?.type === "close" && (
        <Modal
          title="تعديلات غير محفوظة"
          testId="close-modal"
          onCancel={cancelModal}
          actions={[
            { label: "حفظ الكل ثم إغلاق", kind: "primary", testId: "close-save", onClick: () => void saveAllThenClose() },
            {
              label: "إغلاق دون حفظ", kind: "danger", testId: "close-discard",
              onClick: () => invoke("confirm_close").catch(fail),
            },
            { label: "إلغاء", testId: "close-cancel", onClick: cancelModal },
          ]}
        >
          <p>توجد ملفات فيها تعديلات لم تُحفظ:</p>
          <ul>
            {Object.values(docs).filter(isDirty).map((d) => <li key={d.name}>{d.name}</li>)}
          </ul>
        </Modal>
      )}

      {modal?.type === "switch-project" && (
        <Modal
          title="تعديلات غير محفوظة"
          onCancel={cancelModal}
          actions={[
            {
              label: "متابعة دون حفظ", kind: "danger",
              onClick: () => { setModal(null); void pickFolder(); },
            },
            { label: "إلغاء", onClick: cancelModal },
          ]}
        >
          <p>فتح مجلد آخر سيغلق الملفات المفتوحة، وفيها تعديلات لم تُحفظ. احفظها أولاً (Ctrl+S) إن أردت.</p>
        </Modal>
      )}

      {modal?.type === "preset" && activeDoc && (
        <Modal
          title={`الإدخال الجاهز — ${activeDoc.name}`}
          testId="preset-modal"
          onCancel={cancelModal}
          actions={[
            {
              label: "حفظ كملف .in", kind: "primary", testId: "preset-save",
              disabled: activeDoc.input === activeDoc.savedInput, onClick: () => void savePreset().then(cancelModal),
            },
            { label: "إغلاق", onClick: cancelModal },
          ]}
        >
          <p>إن لم يكن فارغاً يُوجَّه إلى البرنامج عند التشغيل (‎&lt; الملف.in‎)، سطر لكل استدعاء اقرأ().</p>
          <textarea
            className="preset-text" dir="auto" value={activeDoc.input} data-testid="preset-text"
            onChange={(e) => updateDoc(activeDoc.name, { input: e.target.value })}
          />
        </Modal>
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

interface NewFileModalProps {
  existing: string[];
  onCreate: (name: string, replaceExisting: boolean) => void;
  onOpenExisting: (name: string) => void;
  onCancel: () => void;
}

function NewFileModal({ existing, onCreate, onOpenExisting, onCancel }: NewFileModalProps) {
  const [name, setName] = useState("جديد.م");
  const trimmed = name.trim();
  const error = validateFileName(trimmed);
  const exists = !error && existing.includes(trimmed);

  return (
    <Modal
      title="ملف جديد"
      testId="new-file-modal"
      onCancel={onCancel}
      actions={
        exists
          ? [
              { label: "فتح الملف الموجود", kind: "primary", testId: "new-open-existing", onClick: () => onOpenExisting(trimmed) },
              { label: "استبداله بملف فارغ", kind: "danger", testId: "new-replace", onClick: () => onCreate(trimmed, true) },
              { label: "إلغاء", onClick: onCancel },
            ]
          : [
              { label: "إنشاء", kind: "primary", testId: "new-create", disabled: Boolean(error), onClick: () => onCreate(trimmed, false) },
              { label: "إلغاء", onClick: onCancel },
            ]
      }
    >
      <label className="field-label" htmlFor="new-file-name">اسم الملف (بالامتداد .م):</label>
      <input
        id="new-file-name"
        className="field-input"
        dir="auto"
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !error && !exists) onCreate(trimmed, false);
        }}
        data-testid="new-file-name"
      />
      {error && <p className="field-error" data-testid="new-file-error">{error}</p>}
      {exists && (
        <p className="field-error" data-testid="new-file-exists">
          يوجد ملف بهذا الاسم. الاستبدال لا يُكتب على القرص إلا عند الحفظ.
        </p>
      )}
    </Modal>
  );
}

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

  useEffect(() => {
    let alive = true;
    invoke<RunOptions>("compiler_options")
      .then((r) => alive && setOptions(r.options))
      .catch((err) => alive && (setOptions([]), setOptionsError(String(err))));
    return () => { alive = false; };
  }, []);

  const isOn = (o: CompilerOption) => (o.dev_only && profile === "final" ? false : flags[o.flag] ?? o.dev_only);

  return (
    <Modal
      title="الإعدادات"
      testId="settings-modal"
      onCancel={onCancel}
      actions={[
        {
          label: "حفظ", kind: "primary", testId: "settings-save", 
          onClick: () => onSave({
            ...settings, meem_path: meemPath.trim() || null,
            run_profile: profile, run_flags: flags, extra_args: extraArgs.trim(),
            shell: shell.trim() || null, terminal_font: terminalFont.trim() || null,
            terminal_font_size: Math.min(40, Math.max(0, Math.round(Number(terminalSize)) || 0)),
          }),
        },
        { label: "إلغاء", onClick: onCancel },
      ]}
    >
      <label className="field-label">مجلد المشروع:</label>
      <div className="field-row">
        <span className="field-static" dir="ltr">{settings.project_dir ?? "—"}</span>
        <button className="btn btn-quiet" onClick={onPickFolder}>📂 تغيير</button>
      </div>

      <label className="field-label" htmlFor="set-profile">وضع التشغيل:</label>
      <select
        id="set-profile" className="field-input" value={profile}
        onChange={(e) => setProfile(e.target.value)} data-testid="settings-profile"
      >
        <option value="dev">تطوير (مع خيارات الكشف إن دعمها المجمّع)</option>
        <option value="final">نهائي (بلا خيارات التطوير)</option>
      </select>

      <label className="field-label">خيارات المجمّع عند التشغيل:</label>
      <div className="option-list" data-testid="settings-options">
        {options === null && <p className="field-hint">يُسأل المجمّع عن خياراته…</p>}
        {options?.length === 0 && (
          <p className="field-hint">{optionsError ?? "المجمّع في هذا المشروع لا يعلن عن خيارات تشغيل."}</p>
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
              {o.dev_only && (profile === "final" ? " — لا يُمرَّر في الوضع النهائي" : " — خيار تطوير، مفعّل افتراضياً")}
            </span>
          </label>
        ))}
      </div>
      <p className="field-hint">القائمة من نص مساعدة المجمّع نفسه؛ خيار جديد فيه يظهر هنا تلقائياً.</p>

      <label className="field-label" htmlFor="set-extra">وسائط إضافية (تُلحق بأمر التشغيل كما هي):</label>
      <input
        id="set-extra" className="field-input" dir="ltr" value={extraArgs}
        onChange={(e) => setExtraArgs(e.target.value)} placeholder="--اسم-الخيار ..." data-testid="settings-extra"
      />

      <label className="field-label" htmlFor="set-shell">صدفة الطرفية (فارغ = ‎$SHELL‎؛ تُطبَّق على الطرفيات الجديدة):</label>
      <input
        id="set-shell" className="field-input" dir="ltr" value={shell} placeholder="/bin/bash"
        onChange={(e) => setShell(e.target.value)} data-testid="settings-shell"
      />
      <label className="field-label" htmlFor="set-term-font">خط الطرفية (سلسلة خطوط؛ فارغ = الافتراضية) وحجمه:</label>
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
      <p className="field-hint">الطرفية تحتاج خطاً ثابت العرض فيه حروف عربية بعرض الخلية نفسه، مثل DejaVu Sans Mono.</p>

      <label className="field-label" htmlFor="set-meem">مسار المجمّع meem (فارغ = يُبحث عنه في PATH):</label>
      <input
        id="set-meem" className="field-input" dir="ltr" value={meemPath} data-testid="settings-meem"
        onChange={(e) => setMeemPath(e.target.value)} placeholder={env?.meem || "meem"}
      />
      <p className="field-hint">
        {env?.ok ? `المستعمل الآن: meem ${env.version} (عقد الأدوات ${env.contract})` : "المحرر يحتاج المجمّع مثبّتاً كأمر مستقل؛ خطوات التثبيت في docs/cli.md بمجلد المجمّع."}
      </p>
    </Modal>
  );
}
