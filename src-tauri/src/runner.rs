//! محرك التشغيل: يشغّل المجمّع في الخلفية، يبثّ مخرجاته كأحداث، ويتيح الإدخال والإيقاف والمهلة.
//!
//! الأحداث المرسلة للواجهة:
//!   * "run-output" { run_id, stream: "stdout" | "stderr", text }
//!   * "run-exit"   { run_id, code, reason: "exited" | "stopped" | "timeout" | "closed", duration_ms }

use std::io::{Read, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::files::source_path;
use crate::settings::resolve_interpreter;
use crate::AppState;

/// تشغيل جارٍ واحد على الأكثر.
struct ActiveRun {
    run_id: u64,
    pid: u32,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    /// سبب الإنهاء إن قُتلت العملية من المحرر (إيقاف / مهلة / إغلاق).
    kill_reason: Arc<Mutex<Option<&'static str>>>,
}

#[derive(Default)]
pub struct RunSlot {
    active: Arc<Mutex<Option<ActiveRun>>>,
    next_id: AtomicU64,
}

impl RunSlot {
    /// يقتل العملية الجارية وكل أبنائها (إن وُجدت) ويسجل السبب.
    pub fn kill_running(&self, reason: &'static str) -> bool {
        let guard = self.active.lock().unwrap();
        match guard.as_ref() {
            Some(run) => {
                run.kill_reason.lock().unwrap().get_or_insert(reason);
                kill_process_tree(run.pid);
                true
            }
            None => false,
        }
    }
}

/// العملية تُنشأ في مجموعة عمليات خاصة بها، فيُقتل معها كل ما شغّلته.
#[cfg(unix)]
fn kill_process_tree(pid: u32) {
    let _ = Command::new("kill")
        .args(["-KILL", "--", &format!("-{pid}")])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(windows)]
fn kill_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[derive(Clone, Serialize)]
struct OutputEvent<'a> {
    run_id: u64,
    stream: &'a str,
    text: String,
}

#[derive(Clone, Serialize)]
struct ExitEvent {
    run_id: u64,
    code: Option<i32>,
    reason: &'static str,
    duration_ms: u128,
}

/// يقرأ مجرى مخرجات ويبثّه على دفعات، دون قطع حرف UTF-8 متعدد البايتات بين دفعتين.
fn pump<R: Read>(mut reader: R, app: AppHandle, run_id: u64, stream: &'static str) {
    let mut buf = [0u8; 16 * 1024];
    let mut pending: Vec<u8> = Vec::new();
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        pending.extend_from_slice(&buf[..n]);
        let valid_up_to = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            // بايتات ناقصة في آخر الدفعة تنتظر البقية؛ البايتات الفاسدة فعلاً تُستبدل
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => pending.len(),
        };
        if valid_up_to > 0 {
            let text = String::from_utf8_lossy(&pending[..valid_up_to]).to_string();
            pending.drain(..valid_up_to);
            let _ = app.emit("run-output", OutputEvent { run_id, stream, text });
        }
        // مهلة قصيرة تجمّع مخرجات البرامج الغزيرة في أحداث أقل (وتكبح البرنامج عبر الأنبوب)
        thread::sleep(Duration::from_millis(8));
    }
    if !pending.is_empty() {
        let text = String::from_utf8_lossy(&pending).to_string();
        let _ = app.emit("run-output", OutputEvent { run_id, stream, text });
    }
}

/// يبدأ تشغيل ملف محفوظ من مجلد المشروع ويرجع رقم التشغيل فوراً؛ المخرجات والنهاية تصل كأحداث.
#[tauri::command(async)]
pub fn run_start(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    preset_input: String,
) -> Result<u64, String> {
    let path = source_path(&state, &name)?;
    if !path.is_file() {
        return Err(format!("الملف '{name}' غير محفوظ على القرص"));
    }
    let settings = state.settings.lock().unwrap().clone();
    let project_dir = settings.project_path()?;
    let interpreter = resolve_interpreter(&settings)?;

    let mut slot = state.run.active.lock().unwrap();
    if slot.is_some() {
        return Err("يوجد برنامج قيد التشغيل؛ أوقفه أولاً".into());
    }

    let mut cmd = Command::new(&interpreter.program);
    cmd.arg("-m")
        .arg("my_compiler.main")
        .arg(&name)
        .current_dir(&project_dir)
        .env("PYTHONUTF8", "1")
        .env("PYTHONUNBUFFERED", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(root) = settings.compiler_root_path() {
        cmd.env("PYTHONPATH", root);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000 | 0x0000_0200); // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("فشل تشغيل المفسّر '{}': {e}", interpreter.program))?;

    let run_id = state.run.next_id.fetch_add(1, Ordering::SeqCst) + 1;
    let started = Instant::now();
    let pid = child.id();
    let stdin = Arc::new(Mutex::new(child.stdin.take()));
    let kill_reason: Arc<Mutex<Option<&'static str>>> = Arc::new(Mutex::new(None));

    // الإدخال الجاهز يُكتب في خيط مستقل (قد يكون كبيراً والبرنامج لم يبدأ القراءة بعد)،
    // ويبقى stdin مفتوحاً بعده للإدخال اليدوي.
    if !preset_input.is_empty() {
        let stdin = Arc::clone(&stdin);
        thread::spawn(move || {
            if let Some(pipe) = stdin.lock().unwrap().as_mut() {
                let _ = pipe.write_all(preset_input.as_bytes());
                let _ = pipe.flush();
            }
        });
    }

    let stdout = child.stdout.take().expect("stdout piped");
    let stderr = child.stderr.take().expect("stderr piped");
    let out_thread = {
        let app = app.clone();
        thread::spawn(move || pump(stdout, app, run_id, "stdout"))
    };
    let err_thread = {
        let app = app.clone();
        thread::spawn(move || pump(stderr, app, run_id, "stderr"))
    };

    // المهلة الاختيارية
    if settings.timeout_secs > 0 {
        let active = Arc::clone(&state.run.active);
        let kill_reason = Arc::clone(&kill_reason);
        let limit = Duration::from_secs(settings.timeout_secs);
        thread::spawn(move || {
            while started.elapsed() < limit {
                thread::sleep(Duration::from_millis(100));
                let still_running = matches!(active.lock().unwrap().as_ref(), Some(r) if r.run_id == run_id);
                if !still_running {
                    return;
                }
            }
            let guard = active.lock().unwrap();
            if matches!(guard.as_ref(), Some(r) if r.run_id == run_id) {
                kill_reason.lock().unwrap().get_or_insert("timeout");
                kill_process_tree(pid);
            }
        });
    }

    *slot = Some(ActiveRun { run_id, pid, stdin: Arc::clone(&stdin), kill_reason: Arc::clone(&kill_reason) });
    drop(slot);

    // خيط الانتظار: يعلن النهاية بعد اكتمال قراءة المجريين كي لا يسبق حدثُ النهاية آخرَ المخرجات
    let active = Arc::clone(&state.run.active);
    thread::spawn(move || {
        let status = child.wait();
        let _ = out_thread.join();
        let _ = err_thread.join();
        stdin.lock().unwrap().take();
        {
            let mut guard = active.lock().unwrap();
            if matches!(guard.as_ref(), Some(r) if r.run_id == run_id) {
                *guard = None;
            }
        }
        let reason = kill_reason.lock().unwrap().unwrap_or("exited");
        let code = status.ok().and_then(|s| s.code());
        let _ = app.emit(
            "run-exit",
            ExitEvent { run_id, code, reason, duration_ms: started.elapsed().as_millis() },
        );
    });

    Ok(run_id)
}

#[tauri::command(async)]
pub fn run_stop(state: State<AppState>) -> bool {
    state.run.kill_running("stopped")
}

fn with_stdin<T>(state: &State<AppState>, f: impl FnOnce(&mut Option<ChildStdin>) -> Result<T, String>) -> Result<T, String> {
    let stdin = {
        let guard = state.run.active.lock().unwrap();
        let run = guard.as_ref().ok_or("لا يوجد برنامج قيد التشغيل")?;
        Arc::clone(&run.stdin)
    };
    let mut pipe = stdin.lock().unwrap();
    f(&mut pipe)
}

/// يرسل نصاً إلى stdin البرنامج الجاري (الواجهة تضيف نهاية السطر).
#[tauri::command(async)]
pub fn run_input(state: State<AppState>, text: String) -> Result<(), String> {
    with_stdin(&state, |pipe| {
        let pipe = pipe.as_mut().ok_or("أُغلق إدخال هذا البرنامج")?;
        pipe.write_all(text.as_bytes())
            .and_then(|_| pipe.flush())
            .map_err(|e| format!("تعذّر إرسال الإدخال: {e}"))
    })
}

/// يغلق stdin: البرنامج يرى «نهاية الإدخال».
#[tauri::command(async)]
pub fn run_close_stdin(state: State<AppState>) -> Result<(), String> {
    with_stdin(&state, |pipe| {
        pipe.take();
        Ok(())
    })
}
