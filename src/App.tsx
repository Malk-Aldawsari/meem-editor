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
  Doc, EnvInfo, ExitEvent, FileEntry, LoadedFile, OutputEvent, RunStatus, SaveResult, Segment,
  SegmentKind, Settings, isDirty, validateFileName,
} from "./types";
import "./styles/editor.css";

const IDLE: RunStatus = { kind: "idle", label: "جاهز", code: null };
const RUNNING: RunStatus = { kind: "running", label: "⏳ قيد التشغيل…", code: null };

/** أقصى ما يُحتفظ به من نص المخرجات؛ الأقدم يُحذف كي لا تثقل الواجهة مع البرامج الغزيرة. */
const MAX_OUTPUT_CHARS = 400_000;

/** ما يُنفَّذ بعد نجاح الحفظ. */
type AfterSave = "nothing" | "run";

type ModalState =
  | { type: "new-file" }
  | { type: "conflict"; name: string; then: AfterSave }
  | { type: "exists"; name: string; then: AfterSave }
  | { type: "close" }
  | { type: "switch-project" }
  | { type: "settings" };

function appendSegments(prev: Segment[], added: Segment[]): Segment[] {
  const out = prev.slice();
  for (const seg of added) {
    const last = out[out.length - 1];
    if (last && last.kind === seg.kind) out[out.length - 1] = { kind: seg.kind, text: last.text + seg.text };
    else out.push(seg);
  }
  let total = out.reduce((n, s) => n + s.text.length, 0);
  while (total > MAX_OUTPUT_CHARS && out.length > 0) {
    const excess = total - MAX_OUTPUT_CHARS;
    if (out[0].text.length <= excess) {
      total -= out[0].text.length;
      out.shift();
    } else {
      out[0] = { kind: out[0].kind, text: out[0].text.slice(excess) };
      total -= excess;
    }
  }
  return out;
}

function classifyExit(e: ExitEvent, sawWarning: boolean): RunStatus {
  if (e.reason === "stopped") return { kind: "stopped", label: "■ أُوقف", code: e.code };
  if (e.reason === "timeout") return { kind: "timeout", label: "⏱ انتهت المهلة", code: e.code };
  switch (e.code) {
    case 0:
      return sawWarning
        ? { kind: "warnings", label: "✅ نجح مع تحذيرات", code: 0 }
        : { kind: "ok", label: "✅ نجح", code: 0 };
    case 2:
      return { kind: "compile", label: "❌ خطأ في الكود (قبل التنفيذ)", code: 2 };
    case 3:
      return { kind: "runtime", label: "❌ خطأ أثناء التشغيل", code: 3 };
    case 1:
      return { kind: "internal", label: "❌ خطأ داخلي في المجمّع أو البيئة", code: 1 };
    case null:
      return { kind: "crashed", label: "❌ انهار البرنامج (أنهاه النظام)", code: null };
    default:
      return { kind: "other", label: "❌ انتهى برمز غير متوقع", code: e.code };
  }
}

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [env, setEnv] = useState<EnvInfo | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [docs, setDocs] = useState<Record<string, Doc>>({});
  const [active, setActive] = useState<string | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [status, setStatus] = useState<RunStatus>(IDLE);
  const [stdinOpen, setStdinOpen] = useState(false);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // نسخ حديثة للقراءة داخل المعالجات غير المتزامنة
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const activeRef = useRef(active);
  activeRef.current = active;

  const editorRef = useRef<CodeEditorHandle>(null);
  /** لقطة حالة المحرر (مع سجل التراجع) لكل ملف غير معروض حالياً. */
  const editorStates = useRef(new Map<string, unknown>());
  const run = useRef({ lastDone: 0, sawWarning: false, pending: [] as Segment[], frame: 0 });

  const isRunning = status.kind === "running";
  const activeDoc = active ? docs[active] : undefined;
  const anyDirty = useMemo(() => Object.values(docs).some(isDirty), [docs]);

  const fail = (err: unknown) => setNotice(typeof err === "string" ? err : String((err as Error)?.message ?? err));

  const updateDoc = useCallback((name: string, patch: Partial<Doc>) => {
    setDocs((prev) => (prev[name] ? { ...prev, [name]: { ...prev[name], ...patch } } : prev));
  }, []);

  // ------------------------------------------------------------- المخرجات

  const pushOutput = useCallback((kind: SegmentKind, text: string) => {
    const r = run.current;
    r.pending.push({ kind, text });
    if (!r.frame) {
      r.frame = requestAnimationFrame(() => {
        const added = r.pending;
        r.pending = [];
        r.frame = 0;
        setSegments((prev) => appendSegments(prev, added));
      });
    }
  }, []);

  // ------------------------------------------------------- المشروع والبيئة

  const refreshEnv = useCallback(async () => {
    setEnv(null);
    try {
      setEnv(await invoke<EnvInfo>("env_info"));
    } catch (err) {
      fail(err);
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
    }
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
    setSegments([{ kind: "system", text: `▶ تشغيل ${name}\n` }]);
    setStatus(RUNNING);
    setStdinOpen(true);
    try {
      await invoke<number>("run_start", { name, presetInput: preset });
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

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];
    const track = (p: Promise<() => void>) =>
      p.then((un) => (disposed ? un() : unlisteners.push(un)));

    track(listen<OutputEvent>("run-output", ({ payload }) => {
      if (payload.run_id <= run.current.lastDone) return;
      if (payload.stream === "stderr" && payload.text.includes("[تحذير")) run.current.sawWarning = true;
      pushOutput(payload.stream, payload.text);
    }));
    track(listen<ExitEvent>("run-exit", ({ payload }) => {
      if (payload.run_id <= run.current.lastDone) return;
      run.current.lastDone = payload.run_id;
      const result = classifyExit(payload, run.current.sawWarning);
      const seconds = (payload.duration_ms / 1000).toFixed(2);
      const code = result.code !== null ? `، رمز الخروج ${result.code}` : "";
      pushOutput("system", `\n── ${result.label}${code} · ${seconds} ث ──\n`);
      setStatus(result);
      setStdinOpen(false);
    }));
    track(listen("close-requested", () => setModal({ type: "close" })));

    return () => {
      disposed = true;
      unlisteners.forEach((un) => un());
    };
  }, [pushOutput]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
      };
    }
  }, [openProjectDir]);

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
            onOpenFolder={() => (anyDirty ? setModal({ type: "switch-project" }) : void pickFolder())}
            onNewFile={() => setModal({ type: "new-file" })}
            onSave={handleSave}
            onRun={handleRun}
            onStop={handleStop}
            onSettings={() => setModal({ type: "settings" })}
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

          <Terminal
            segments={segments}
            isRunning={isRunning}
            stdinOpen={stdinOpen}
            presetInput={activeDoc?.input ?? ""}
            presetDirty={activeDoc ? activeDoc.input !== activeDoc.savedInput : false}
            hasFile={Boolean(activeDoc)}
            onPresetChange={(text) => activeDoc && updateDoc(activeDoc.name, { input: text })}
            onPresetSave={() => void savePreset()}
            onSendLine={(line) => void sendLine(line)}
            onCloseStdin={() => void closeStdin()}
            onClear={() => setSegments([])}
          />
        </div>
      </div>

      <StatusBar projectDir={settings?.project_dir ?? null} env={env} status={status} />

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
  const timeout = Number(timeoutText);
  const timeoutValid = Number.isInteger(timeout) && timeout >= 0;

  return (
    <Modal
      title="الإعدادات"
      testId="settings-modal"
      onCancel={onCancel}
      actions={[
        {
          label: "حفظ", kind: "primary", testId: "settings-save", disabled: !timeoutValid,
          onClick: () => onSave({ ...settings, timeout_secs: timeout, interpreter: interpreter.trim() || null }),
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
