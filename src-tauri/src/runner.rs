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
use crate::language::discover_options;
use crate::options;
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

/// يقتل عملية واحدة بلا مجموعتها (لعمليات المجمّع القصيرة مثل الفحص).
#[cfg(unix)]
pub fn kill_pid(pid: u32) {
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGKILL);
    }
}

#[cfg(windows)]
pub fn kill_pid(pid: u32) {
    kill_process_tree(pid);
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

/// مخزن مجرى واحد: يجمع البايتات ويبثّ ما اكتمل منها نصاً، دون قطع حرف UTF-8 بين دفعتين.
struct StreamBuffer {
    name: &'static str,
    pending: Vec<u8>,
}

impl StreamBuffer {
    fn new(name: &'static str) -> Self {
        Self { name, pending: Vec::new() }
    }

    fn push(&mut self, bytes: &[u8], app: &AppHandle, run_id: u64) {
        self.pending.extend_from_slice(bytes);
        let valid_up_to = match std::str::from_utf8(&self.pending) {
            Ok(_) => self.pending.len(),
            // بايتات ناقصة في آخر الدفعة تنتظر البقية؛ البايتات الفاسدة فعلاً تُستبدل
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            Err(_) => self.pending.len(),
        };
        if valid_up_to > 0 {
            let text = String::from_utf8_lossy(&self.pending[..valid_up_to]).to_string();
            self.pending.drain(..valid_up_to);
            let _ = app.emit("run-output", OutputEvent { run_id, stream: self.name, text });
        }
    }

    fn finish(&mut self, app: &AppHandle, run_id: u64) {
        if !self.pending.is_empty() {
            let text = String::from_utf8_lossy(&self.pending).to_string();
            self.pending.clear();
            let _ = app.emit("run-output", OutputEvent { run_id, stream: self.name, text });
        }
    }
}

const READ_CHUNK: usize = 16 * 1024;

/// البرنامج الذي يملأ المخزن كاملاً يطبع أسرع مما يمكن عرضه، فنكبحه (عبر امتلاء الأنبوب)
/// كي لا يُغرق الواجهة بالأحداث.
fn throttle(read_len: usize) {
    if read_len == READ_CHUNK {
        thread::sleep(Duration::from_millis(120));
    }
}

/// يبثّ stdout و stderr من خيط واحد بترتيبهما الزمني: ينتظر أيهما يجهز أولاً، وإن جهزا معاً
/// يُقرأ stdout أولاً (المجمّع يفرّغ stdout قبل أن يكتب خطأ التشغيل على stderr).
#[cfg(unix)]
fn pump_outputs(
    mut stdout: std::process::ChildStdout,
    mut stderr: std::process::ChildStderr,
    app: AppHandle,
    run_id: u64,
) {
    use std::os::unix::io::AsRawFd;

    let mut out = StreamBuffer::new("stdout");
    let mut err = StreamBuffer::new("stderr");
    let mut buf = vec![0u8; READ_CHUNK];
    let (mut out_open, mut err_open) = (true, true);

    while out_open || err_open {
        let mut fds = [
            libc::pollfd { fd: if out_open { stdout.as_raw_fd() } else { -1 }, events: libc::POLLIN, revents: 0 },
            libc::pollfd { fd: if err_open { stderr.as_raw_fd() } else { -1 }, events: libc::POLLIN, revents: 0 },
        ];
        let ready = unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) };
        if ready < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        // POLLHUP بلا بيانات = الطرف الآخر أُغلق؛ read ترجع 0 فنعلّم المجرى مغلقاً
        if out_open && fds[0].revents != 0 {
            match stdout.read(&mut buf) {
                Ok(0) | Err(_) => out_open = false,
                Ok(n) => {
                    out.push(&buf[..n], &app, run_id);
                    throttle(n);
                    continue; // نستنفد stdout الجاهز قبل النظر في stderr
                }
            }
        }
        if err_open && fds[1].revents != 0 {
            match stderr.read(&mut buf) {
                Ok(0) | Err(_) => err_open = false,
                Ok(n) => err.push(&buf[..n], &app, run_id),
            }
        }
    }
    out.finish(&app, run_id);
    err.finish(&app, run_id);
}

/// على ويندوز لا يتوفر انتظار مشترك للأنابيب المجهولة: خيط لكل مجرى، والترتيب بينهما تقريبي.
#[cfg(not(unix))]
fn pump_outputs(
    stdout: std::process::ChildStdout,
    stderr: std::process::ChildStderr,
    app: AppHandle,
    run_id: u64,
) {
    fn pump<R: Read>(mut reader: R, app: AppHandle, run_id: u64, name: &'static str) {
        let mut stream = StreamBuffer::new(name);
        let mut buf = vec![0u8; READ_CHUNK];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    stream.push(&buf[..n], &app, run_id);
                    throttle(n);
                }
            }
        }
        stream.finish(&app, run_id);
    }
    let err_app = app.clone();
    let err_thread = thread::spawn(move || pump(stderr, err_app, run_id, "stderr"));
    pump(stdout, app, run_id, "stdout");
    let _ = err_thread.join();
}

#[derive(Serialize)]
pub struct RunStarted {
    pub run_id: u64,
    /// الخيارات والوسائط التي مُرّرت للمجمّع مع اسم الملف.
    pub args: Vec<String>,
}

/// يبدأ تشغيل ملف محفوظ من مجلد المشروع ويرجع رقم التشغيل فوراً؛ المخرجات والنهاية تصل كأحداث.
#[tauri::command(async)]
pub fn run_start(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    preset_input: String,
) -> Result<RunStarted, String> {
    let path = source_path(&state, &name)?;
    if !path.is_file() {
        return Err(format!("الملف '{name}' غير محفوظ على القرص"));
    }
    let settings = state.settings.lock().unwrap().clone();
    let project_dir = settings.project_path()?;
    let interpreter = resolve_interpreter(&settings)?;

    // خيارات التشغيل: المفعّل في الإعدادات من بين ما يعلن عنه المجمّع الآن، ثم الوسائط الحرة
    let flags = options::effective_flags(&settings, &discover_options(&settings)?);
    let extra = options::extra_args(&settings)?;

    let mut slot = state.run.active.lock().unwrap();
    if slot.is_some() {
        return Err("يوجد برنامج قيد التشغيل؛ أوقفه أولاً".into());
    }

    let mut cmd = Command::new(&interpreter.program);
    cmd.arg("-m")
        .arg("my_compiler.main")
        .arg(&name)
        .args(&flags)
        .args(&extra)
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
        // stdin يبقى مفتوحاً، فسطر أخير بلا نهاية سطر سيجعل اقرأ() تنتظر بقيته؛ نكمله
        let mut preset_input = preset_input;
        if !preset_input.ends_with('\n') {
            preset_input.push('\n');
        }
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
    let output_thread = {
        let app = app.clone();
        thread::spawn(move || pump_outputs(stdout, stderr, app, run_id))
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
        let _ = output_thread.join();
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

    Ok(RunStarted { run_id, args: flags.into_iter().chain(extra).collect() })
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
