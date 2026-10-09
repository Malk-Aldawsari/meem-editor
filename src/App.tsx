import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Header } from "./components/Header";
import { CodeEditor, CodeEditorHandle } from "./components/CodeEditor";
import { Sidebar, SidebarItem } from "./components/Sidebar";
import { Terminal } from "./components/Terminal";
import { StatusBar } from "./components/StatusBar";
import { Modal } from "./components/Modal";
import {
  CompilerOption, Doc, EnvInfo, ExitEvent, FileEntry, FixResult, LoadedFile, OutputBlock, OutputEvent, RunOptions, RunStarted,
  RunStatus, SOURCE_EXT, SaveResult, Segment, SegmentKind, Settings, isDirty, validateFileName,
} from "./types";
import { EMPTY_LANGUAGE, LanguageInfo, LanguageTables, buildTables } from "./language/info";
import { CheckResult, CompilerDiagnostic, parseTextDiagnostics } from "./language/diagnostics";
import { Problem, buildProblems, countProblems, dirOf, markersFor, mergeProblems, resolvePath } from "./language/problems";
import { buildOutline } from "./language/outline";
import { ModuleCandidate, ModuleInfo, ModuleServices } from "./language/assist";
import { ProblemsPanel } from "./components/ProblemsPanel";
import { DEFAULT_TERMINAL_FONT, DEFAULT_TERMINAL_FONT_SIZE, TerminalPanel, TerminalPanelHandle } from "./terminal/TerminalPanel";
import { classifyExit, explainExit } from "./run/status";
import "./styles/editor.css";

const IDLE: RunStatus = { kind: "idle", label: "جاهز", code: null };
const RUNNING: RunStatus = { kind: "running", label: "⏳ قيد التشغيل…", code: null };

/** أقصى ما يُحتفظ به من نص المخرجات؛ الأقدم يُحذف كي لا تثقل الواجهة مع البرامج الغزيرة. */
const MAX_OUTPUT_CHARS = 200_000;
/** أقل فاصل بين تحديثين لعرض المخرجات (ms). */
const FLUSH_INTERVAL_MS = 80;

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
  | { type: "settings" };

/** كتلة المخرجات تُغلق عند أول نهاية سطر بعد بلوغ هذا الحجم. */
const BLOCK_CHARS = 2000;
const BLOCK_HARD_LIMIT = 50_000;
let nextBlockId = 1;

/** يلحق مخرجات جديدة بقائمة الكتل؛ الكتل المغلقة تبقى بهويتها فلا يعيد React رسمها. */
function appendOutput(prev: OutputBlock[], added: Segment[]): OutputBlock[] {
  const out = prev.slice();
  for (const seg of added) {
    let text = seg.text;
    while (text.length > 0) {
      let last = out[out.length - 1];
      if (!last || last.closed) {
        last = { id: nextBlockId++, segs: [], chars: 0, closed: false };
        out.push(last);
      } else {
        last = { ...last, segs: last.segs.slice() };
        out[out.length - 1] = last;
      }
      let take = text;
      if (last.chars + text.length >= BLOCK_CHARS) {
        const newline = text.indexOf("\n", Math.max(0, BLOCK_CHARS - last.chars - 1));
        if (newline >= 0) {
          take = text.slice(0, newline + 1);
          last.closed = true;
        } else if (last.chars + text.length >= BLOCK_HARD_LIMIT) {
          last.closed = true;       // سطر واحد طويل جداً
        }
      }
      const tail = last.segs[last.segs.length - 1];
      if (tail && tail.kind === seg.kind) last.segs[last.segs.length - 1] = { kind: seg.kind, text: tail.text + take };
      else last.segs.push({ kind: seg.kind, text: take });
      last.chars += take.length;
      text = text.slice(take.length);
    }
  }
  let total = out.reduce((n, b) => n + b.chars, 0);
  while (total > MAX_OUTPUT_CHARS && out.length > 1) {
    total -= out[0].chars;
    out.shift();
  }
  return out;
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  const [active, setActive] = useState<string | null>(null);
  const [output, setOutput] = useState<OutputBlock[]>([]);
  const [status, setStatus] = useState<RunStatus>(IDLE);
  const [stdinOpen, setStdinOpen] = useState(false);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fixing, setFixing] = useState(false);
  /** ما يُعرض أسفل المحرر: لوحة المخرجات القديمة، أو الطرفية الحقيقية. */
  const [bottom, setBottom] = useState<"output" | "terminal">("output");
  const terminalRef = useRef<TerminalPanelHandle>(null);
  /** جداول اللغة من المجمّع (فارغة إلى أن يصل الوصف). */
  const [tables, setTables] = useState<LanguageTables>(EMPTY_TABLES);
  /** نتيجة آخر فحص، مع الملف الذي تخصه. */
  const [problems, setProblems] = useState<{ name: string; items: Problem[] } | null>(null);
  const [problemsOpen, setProblemsOpen] = useState(false);
  /** الملف الرئيسي: آخر ملف شُغّل. إن كان يستورد الملف المعروض فُحص معه، فتظهر أخطاء أحدهما في الآخر. */
  const [mainFile, setMainFile] = useState<string | null>(null);

  // نسخ حديثة للقراءة داخل المعالجات غير المتزامنة
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const activeRef = useRef(active);
  activeRef.current = active;
  const filesRef = useRef(files);
  filesRef.current = files;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  /** خيارات التشغيل التي يعلن عنها المجمّع الحالي (تُحدَّث مع معلومات البيئة). */
  const runFlagsRef = useRef<string[]>([]);

  const editorRef = useRef<CodeEditorHandle>(null);
  /** لقطة حالة المحرر (مع سجل التراجع) لكل ملف غير معروض حالياً. */
  const editorStates = useRef(new Map<string, unknown>());
  const run = useRef({
    lastDone: 0, sawWarning: false, pending: [] as Segment[], pendingChars: 0, timer: 0,
    /** الملف الذي شُغّل آخر مرة ونص مخرجاته (لروابط «سطر N:M» وللتحليل النصي الاحتياطي). */
    file: null as string | null, text: "",
    /** خيارات المجمّع التي مُرّرت في هذا التشغيل. */
    args: [] as string[],
  });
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

  // ------------------------------------------------------------- المخرجات

  const flushOutput = useCallback(() => {
    const r = run.current;
    window.clearTimeout(r.timer);
    r.timer = 0;
    if (r.pending.length === 0) return;
    const added = r.pending;
    r.pending = [];
    r.pendingChars = 0;
    setOutput((prev) => appendOutput(prev, added));
  }, []);

  const pushOutput = useCallback((kind: SegmentKind, text: string) => {
    const r = run.current;
    r.pending.push({ kind, text });
    r.pendingChars += text.length;
    // برنامج يطبع أسرع مما يُعرض: لا فائدة من رسم ما سيُحذف فوراً، نُبقي آخر ما وصل فقط
    while (r.pendingChars > MAX_OUTPUT_CHARS && r.pending.length > 1) {
      r.pendingChars -= r.pending.shift()!.text.length;
    }
    if (!r.timer) r.timer = window.setTimeout(flushOutput, FLUSH_INTERVAL_MS);
  }, [flushOutput]);

  // ------------------------------------------------------- المشروع والبيئة

  // وصف اللغة يُطلب من المجمّع مع معلومات البيئة: عند الإقلاع وعند تغيير المشروع أو المفسّر
  const refreshEnv = useCallback(async () => {
    setEnv(null);
    try {
      setEnv(await invoke<EnvInfo>("env_info"));
    } catch (err) {
      fail(err);
    }
    invoke<RunOptions>("compiler_options")
      .then((r) => { runFlagsRef.current = r.options.map((o) => o.flag); })
      .catch(() => { runFlagsRef.current = []; });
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

  const startRun = async (name: string) => {
    const doc = docsRef.current[name];
    const preset = doc?.input ?? "";
    run.current.sawWarning = false;
    run.current.pending = [];
    run.current.pendingChars = 0;
    run.current.file = name;
    setMainFile(name);
    run.current.text = "";
    run.current.args = [];
    setOutput(appendOutput([], [{ kind: "system", text: `▶ تشغيل ${name}\n` }]));
    // التشغيل يقرأ الملفات المستوردة من القرص: ما لم يُحفظ منها لا يراه البرنامج
    const unsaved = unsavedExcept(name).map((d) => d.name);
    if (unsaved.length) pushOutput("system", `⚠ ملفات مفتوحة فيها تعديلات غير محفوظة لا يراها التشغيل: ${unsaved.join("، ")}\n`);
    setStatus(RUNNING);
    setStdinOpen(true);
    try {
      const started = await invoke<RunStarted>("run_start", { name, presetInput: preset });
      run.current.args = started.args;
      // الخيارات لاتينية داخل سطر عربي: عزل اتجاهي (LRI…PDI) وعلامة LRM قبل كل خيار، وإلا انقلبت «--» إلى آخره
      if (started.args.length) {
        pushOutput("system", `⚙ خيارات التشغيل: \u2066${started.args.map((a) => `\u200E${a}`).join(" ")}\u2069\n`);
      }
      if (preset) {
        const lines = preset.split("\n").length - (preset.endsWith("\n") ? 1 : 0);
        pushOutput("system", `⌨ أُرسل الإدخال الجاهز (${lines} سطر)\n`);
      }
    } catch (err) {
      pushOutput("system", `تعذّر التشغيل: ${err}\n`);
      setStatus({ kind: "internal", label: "❌ تعذّر بدء التشغيل", code: null });
      setStdinOpen(false);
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
      pushOutput("system", `\n🛠 إصلاح الصيغة القديمة — ${name}\n`);
      if (report) pushOutput("stderr", report + "\n");
      pushOutput("system", `ℹ ${outcome}\n`);
    } catch (err) {
      fail(err);
    } finally {
      setFixing(false);
    }
  };

  const handleStop = () => {
    invoke("run_stop").catch(fail);
  };

  const sendLine = async (line: string) => {
    try {
      await invoke("run_input", { text: line + "\n" });
      pushOutput("stdin", line + "\n");
    } catch (err) {
      pushOutput("system", `${err}\n`);
    }
  };

  const closeStdin = async () => {
    try {
      await invoke("run_close_stdin");
      setStdinOpen(false);
      pushOutput("system", "⏎ نهاية الإدخال\n");
    } catch (err) {
      pushOutput("system", `${err}\n`);
    }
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
        return cached(`list\u0000${name}`, () => invoke<ModuleCandidate[]>("available_modules", { name }));
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** الملفات المفتوحة المعدّلة غير المحفوظة (عدا واحداً): تُمرَّر للمجمّع ليحلّ الاستيراد من محتوى المحرر. */
  const unsavedExcept = (except: string) =>
    Object.values(docsRef.current).filter((d) => d.name !== except && isDirty(d)).map((d) => ({ name: d.name, content: d.content }));

  /** هل يستورد نص الملف main الملفَ target مباشرة؟ (من أسطر الاستيراد، بلا تتبّع ما تستورده الوحدات.) */
  const importsDirectly = (main: string, source: string, target: string) =>
    buildOutline(source, tables).imports.some((imp) => {
      const path = imp.spec.endsWith(extension) ? imp.spec : imp.spec + extension;
      return resolvePath(dirOf(main), path) === target || path.slice(path.lastIndexOf("/") + 1) === target.slice(target.lastIndexOf("/") + 1);
    });

  useEffect(() => {
    if (!checkName || !supportsCheck) return;
    const seq = ++checkSeq.current;
    const timer = window.setTimeout(async () => {
      try {
        const result = await invoke<CheckResult>("check_code", {
          name: checkName, content: checkContent, others: unsavedExcept(checkName),
        });
        let items = buildProblems(checkName, result.diagnostics, extension);
        // هذا الملف جزء من برنامج ملفه الرئيسي غيره (آخر ما شُغّل، أو ملف ظهر في فحصه تشخيص يخص هذا
        // الملف): يُفحص البرنامج كله بالمحتوى الحالي، فتُرى فيه أخطاؤه هناك وأثر تعديله على البرنامج.
        const context = [contextOf.current.get(checkName), mainFile].filter((m): m is string => Boolean(m) && m !== checkName);
        for (const main of new Set(context)) try {
          const open = docsRef.current[main];
          const source = open ? open.content : (await invoke<LoadedFile>("read_file", { name: main })).content;
          const whole = buildProblems(main, (await invoke<CheckResult>("check_code", {
            name: main, content: open ? open.content : null, others: unsavedExcept(main),
          })).diagnostics, extension);
          const mentions = whole.some((p) => p.file === checkName || p.related.some((r) => r.file === checkName));
          if (mentions || importsDirectly(main, source, checkName)) items = mergeProblems(items, whole);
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
   * النقر على موضع في المخرجات: «سطر N:M» يخص ملف التشغيل، و«ملف.م:N:M» أو «ملف.م، سطر N» يخص ذلك
   * الملف (اسمه عند المجمّع نسبي لمجلد الملف المشغَّل).
   */
  const jumpToLocation = (file: string | null, line: number, column: number) => {
    const main = run.current.file;
    if (!main) return;
    if (file === null || file === main.slice(main.lastIndexOf("/") + 1)) return openAt(main, line, column);
    const name = resolvePath(dirOf(main), file);
    if (name === null) return setNotice(`الملف ${file} خارج مجلد المشروع فلا يُفتح في المحرر.`);
    openAt(name, line, column);
  };

  /**
   * موضع في ناتج الطرفية: «ملف.م:N:M» نسبي لمجلد المشروع (حيث تعمل الصدفة) أو لمجلد الملف الرئيسي؛
   * و«سطر N:M» بلا اسم ملف يخص الملف الرئيسي (آخر ما شُغّل)، وإلا الملف المعروض.
   */
  const jumpFromTerminal = (file: string | null, line: number, column: number) => {
    const main = run.current.file ?? activeRef.current;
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

    track(listen<OutputEvent>("run-output", ({ payload }) => {
      if (payload.run_id <= run.current.lastDone) return;
      if (payload.stream === "stderr" && payload.text.includes("[تحذير")) run.current.sawWarning = true;
      if (run.current.text.length < 200_000) run.current.text += payload.text;
      pushOutput(payload.stream, payload.text);
    }));
    track(listen<ExitEvent>("run-exit", ({ payload }) => {
      if (payload.run_id <= run.current.lastDone) return;
      run.current.lastDone = payload.run_id;
      const result = classifyExit(payload, run.current.sawWarning);
      const seconds = (payload.duration_ms / 1000).toFixed(2);
      const code = result.code !== null ? `، رمز الخروج ${result.code}` : "";
      pushOutput("system", `\n── ${result.label}${code} · ${seconds} ث ──\n`);
      const notes = explainExit(result, {
        output: run.current.text,
        timeoutSecs: settingsRef.current?.timeout_secs ?? 0,
        debugAvailable: runFlagsRef.current.includes("--debug"),
        debugUsed: run.current.args.includes("--debug"),
      });
      if (notes.length) pushOutput("system", notes.map((n) => `ℹ ${n}\n`).join(""));
      flushOutput();      // آخر المخرجات تظهر مع الحالة النهائية لا بعدها
      setStatus(result);
      setStdinOpen(false);
      // احتياط: مجمّع لا يدعم --check ← علامات الأخطاء تُستخرج من نص مخرجات التشغيل
      if (!supportsCheckRef.current && run.current.file) {
        setProblems({ name: run.current.file, items: buildProblems(run.current.file, parseTextDiagnostics(run.current.text), SOURCE_EXT) });
      }
    }));
    track(listen("close-requested", () => setModal({ type: "close" })));

    return () => {
      disposed = true;
      unlisteners.forEach((un) => un());
    };
  }, [pushOutput, flushOutput]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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

        <div className="main-content">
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
            terminalShown={bottom === "terminal"}
            onToggleTerminal={() => setBottom((b) => (b === "terminal" ? "output" : "terminal"))}
          />

          {notice && (
            <div className="notice" data-testid="notice">
              <span>{notice}</span>
              <button className="terminal-close" onClick={() => setNotice(null)}>✕</button>
            </div>
          )}

          <div className="editor-area">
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

          <TerminalPanel
            ref={terminalRef}
            projectDir={settings?.project_dir ?? null}
            fontFamily={settings?.terminal_font ?? null}
            fontSize={settings?.terminal_font_size ?? 0}
            extension={extension}
            onLink={jumpFromTerminal}
            visible={bottom === "terminal"}
          />

          {bottom === "output" && <Terminal
            extension={extension}
            blocks={output}
            isRunning={isRunning}
            stdinOpen={stdinOpen}
            presetInput={activeDoc?.input ?? ""}
            presetDirty={activeDoc ? activeDoc.input !== activeDoc.savedInput : false}
            hasFile={Boolean(activeDoc)}
            onPresetChange={(text) => activeDoc && updateDoc(activeDoc.name, { input: text })}
            onPresetSave={() => void savePreset()}
            onSendLine={(line) => void sendLine(line)}
            onCloseStdin={() => void closeStdin()}
            onClear={() => setOutput([])}
            onJump={jumpToLocation}
          />}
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
  const [timeoutText, setTimeoutText] = useState(String(settings.timeout_secs));
  const [interpreter, setInterpreter] = useState(settings.interpreter ?? "");
  const [profile, setProfile] = useState(settings.run_profile === "final" ? "final" : "dev");
  const [flags, setFlags] = useState<Record<string, boolean>>(settings.run_flags ?? {});
  const [extraArgs, setExtraArgs] = useState(settings.extra_args ?? "");
  const [shell, setShell] = useState(settings.shell ?? "");
  const [terminalFont, setTerminalFont] = useState(settings.terminal_font ?? "");
  const [terminalSize, setTerminalSize] = useState(String(settings.terminal_font_size || ""));
  /** خيارات المجمّع الحالي: تُسأل عنها كل مرة تُفتح الإعدادات (null = لم تصل بعد). */
  const [options, setOptions] = useState<CompilerOption[] | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const timeout = Number(timeoutText);
  const timeoutValid = Number.isInteger(timeout) && timeout >= 0;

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
          label: "حفظ", kind: "primary", testId: "settings-save", disabled: !timeoutValid,
          onClick: () => onSave({
            ...settings, timeout_secs: timeout, interpreter: interpreter.trim() || null,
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

      <label className="field-label" htmlFor="set-timeout">مهلة التشغيل بالثواني (0 = بلا مهلة):</label>
      <input
        id="set-timeout" className="field-input" dir="ltr" inputMode="numeric"
        value={timeoutText} onChange={(e) => setTimeoutText(e.target.value)} data-testid="settings-timeout"
      />
      {!timeoutValid && <p className="field-error">اكتب عدداً صحيحاً غير سالب.</p>}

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

      <label className="field-label" htmlFor="set-python">مفسّر بايثون (اتركه فارغاً للاكتشاف التلقائي):</label>
      <input
        id="set-python" className="field-input" dir="ltr" value={interpreter}
        onChange={(e) => setInterpreter(e.target.value)}
        placeholder={env?.interpreter || "‎.env ثم python3 ثم python"}
      />
      <p className="field-hint">
        التلقائي: بايثون البيئة ‎.env‎ داخل المشروع إن وُجدت، وإلا python3 أو python من PATH.
      </p>
    </Modal>
  );
}
