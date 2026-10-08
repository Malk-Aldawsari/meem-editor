//! وصف اللغة والفحص بلا تنفيذ: كلاهما يُطلب من المجمّع نفسه (مصدر واحد للحقيقة).

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::files::validate_name;
use crate::options::{self, CompilerOption};
use crate::settings::{resolve_interpreter, Settings};
use crate::AppState;

/// أقصى مدة لفحص واحد؛ بعدها تُقتل العملية (الفحص لا ينفّذ كود المستخدم، فهذه حماية من تعليق المفسّر).
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

fn compiler_command(settings: &Settings, args: &[&str]) -> Result<Command, String> {
    let interpreter = resolve_interpreter(settings)?;
    let mut cmd = Command::new(&interpreter.program);
    cmd.arg("-m").arg("my_compiler.main").args(args).env("PYTHONUTF8", "1");
    if let Some(root) = settings.compiler_root_path() {
        cmd.env("PYTHONPATH", &root).current_dir(&root);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    Ok(cmd)
}

/// يقتل عملية المجمّع إن لم تنتهِ خلال CHECK_TIMEOUT (finished تُضبط عند انتهائها).
fn kill_after_timeout(pid: u32, finished: Arc<AtomicBool>) {
    thread::spawn(move || {
        let step = Duration::from_millis(100);
        let mut waited = Duration::ZERO;
        while waited < CHECK_TIMEOUT {
            if finished.load(Ordering::SeqCst) {
                return;
            }
            thread::sleep(step);
            waited += step;
        }
        if !finished.load(Ordering::SeqCst) {
            crate::runner::kill_pid(pid);
        }
    });
}

/// بصمة نسخة المجمّع: المفسّر ومجلد الحزمة وأحدث تعديل في ملفاتها. تغيّرها يعني أن الخيارات
/// قد تغيّرت (المجمّع يتطور والمحرر مفتوح)؛ None إن تعذّر تحديد مكان الحزمة فلا يُخزَّن شيء.
fn compiler_stamp(settings: &Settings) -> Option<String> {
    let interpreter = resolve_interpreter(settings).ok()?;
    let package = settings.compiler_root_path()?.join("my_compiler");
    let mut newest = std::time::UNIX_EPOCH;
    let mut count = 0usize;
    for entry in std::fs::read_dir(&package).ok()?.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "py") {
            newest = newest.max(entry.metadata().and_then(|m| m.modified()).ok()?);
            count += 1;
        }
    }
    let nanos = newest.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}|{}|{count}|{nanos}", interpreter.program, package.display()))
}

/// خيارات التشغيل التي يعلن عنها المجمّع الحالي في نص مساعدته (يطبعه حين يُشغَّل بلا ملف).
/// لا قائمة ثابتة في المحرر: خيار جديد في المجمّع يظهر دون تعديل المحرر. النتيجة تُحفظ ما دامت
/// ملفات المجمّع لم تتغير، كي لا يُشغَّل المفسّر مرة إضافية قبل كل تشغيل وفحص.
pub fn discover_options(settings: &Settings) -> Result<Vec<CompilerOption>, String> {
    static CACHE: Mutex<Option<(String, Vec<CompilerOption>)>> = Mutex::new(None);
    let stamp = compiler_stamp(settings);
    if let (Some(stamp), Some((cached, options))) = (&stamp, CACHE.lock().unwrap().as_ref()) {
        if cached == stamp {
            return Ok(options.clone());
        }
    }
    let output = compiler_command(settings, &[])?
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))?;
    let mut usage = String::from_utf8_lossy(&output.stdout).to_string();
    usage.push('\n');
    usage.push_str(&String::from_utf8_lossy(&output.stderr));
    let options = options::parse_options(&usage);
    if let Some(stamp) = stamp {
        *CACHE.lock().unwrap() = Some((stamp, options.clone()));
    }
    Ok(options)
}

#[derive(Serialize)]
pub struct RunOptions {
    /// خيارات المجمّع المتاحة للتبديل (عدا ما يديره المحرر).
    pub options: Vec<CompilerOption>,
    /// ما سيُمرَّر عند التشغيل بالإعدادات الحالية.
    pub effective: Vec<String>,
}

#[tauri::command]
pub async fn compiler_options(state: State<'_, AppState>) -> Result<RunOptions, String> {
    let settings = state.settings.lock().unwrap().clone();
    let options = discover_options(&settings)?;
    let effective = options::effective_flags(&settings, &options);
    Ok(RunOptions { options, effective })
}

/// كلمات اللغة وأنواعها ومدمجاتها ومعاملاتها كما يصفها المجمّع (--list-keywords --json).
/// يُستدعى عند الإقلاع وعند تغيير المشروع أو المفسّر.
#[tauri::command]
pub async fn language_info(state: State<'_, AppState>) -> Result<Value, String> {
    let settings = state.settings.lock().unwrap().clone();
    let output = compiler_command(&settings, &["--list-keywords", "--json"])?
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))?;
    if !output.status.success() {
        return Err("المجمّع في هذا المشروع لا يدعم --list-keywords (نسخة قديمة؟)".into());
    }
    let info: Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("وصف اللغة من المجمّع ليس JSON صالحاً: {e}"))?;
    if info.get("keywords").is_none() || info.get("builtins").is_none() {
        return Err("وصف اللغة من المجمّع ناقص".into());
    }
    Ok(info)
}

/// يفحص محتوى المحرر (ولو لم يُحفظ) دون تنفيذه: الكود يُمرَّر عبر stdin ولا يُكتب على القرص.
/// يرجع كائن التشخيصات كما يطبعه المجمّع (--check --json).
#[tauri::command]
pub async fn check_code(state: State<'_, AppState>, name: String, content: String) -> Result<Value, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    // الفحص يطابق التشغيل: مع --strict تظهر التحذيرات أخطاءً في المحرر كما ستمنع التنفيذ
    let mut args = vec!["--check", "--json", "--stdin", name.as_str()];
    let strict = settings.run_flags.get("--strict").copied().unwrap_or(false)
        && discover_options(&settings).map(|o| o.iter().any(|x| x.flag == "--strict")).unwrap_or(false);
    if strict {
        args.push("--strict");
    }
    let mut child = compiler_command(&settings, &args)?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))?;

    let mut stdin = child.stdin.take().expect("stdin piped");
    let writer = thread::spawn(move || {
        let _ = stdin.write_all(content.as_bytes());
    });

    let finished = Arc::new(AtomicBool::new(false));
    kill_after_timeout(child.id(), Arc::clone(&finished));

    let output = child.wait_with_output();
    finished.store(true, Ordering::SeqCst);
    let _ = writer.join();
    let output = output.map_err(|e| format!("تعذّر الفحص: {e}"))?;

    serde_json::from_slice::<Value>(&output.stdout).map_err(|_| {
        let text = String::from_utf8_lossy(&output.stderr);
        format!("تعذّر الفحص: {}", text.lines().last().unwrap_or("المجمّع لم يُرجع نتيجة").trim())
    })
}

#[derive(Serialize)]
pub struct FixResult {
    /// النص بعد الإصلاح؛ None إن لم يكتب المجمّع ملفاً (لا صيغ قديمة، أو في الكود أخطاء).
    pub fixed: Option<String>,
    /// ما طبعه المجمّع: قائمة ما أُصلح وما تُرك، أو الأخطاء التي منعت الإصلاح.
    pub report: String,
    pub code: Option<i32>,
}

/// مجلد مؤقت يُحذف بكل ما فيه عند الخروج من النطاق (ولو بخطأ).
struct TempDir(std::path::PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// «إصلاح الصيغة القديمة»: يكتب محتوى المحرر في مجلد مؤقت ويشغّل عليه `--fix`، ثم يقرأ الملف
/// الذي كتبه المجمّع بجانبه. لا يُكتب شيء في مجلد المشروع ولا يُمسّ الملف الأصلي؛ الواجهة تطبّق
/// النص الناتج على المحرر كتعديل واحد قابل للتراجع.
#[tauri::command]
pub async fn fix_code(state: State<'_, AppState>, name: String, content: String) -> Result<FixResult, String> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let dir = TempDir(std::env::temp_dir().join(format!(
        "mce-fix-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::SeqCst)
    )));
    std::fs::create_dir_all(&dir.0).map_err(|e| format!("تعذّر إنشاء مجلد مؤقت للإصلاح: {e}"))?;
    let source = dir.0.join(&name);
    std::fs::write(&source, content.as_bytes()).map_err(|e| format!("تعذّر كتابة النسخة المؤقتة: {e}"))?;

    let mut cmd = compiler_command(&settings, &["--fix", name.as_str()])?;
    cmd.current_dir(&dir.0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let child = cmd.spawn().map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))?;
    let finished = Arc::new(AtomicBool::new(false));
    kill_after_timeout(child.id(), Arc::clone(&finished));
    let output = child.wait_with_output();
    finished.store(true, Ordering::SeqCst);
    let output = output.map_err(|e| format!("تعذّر الإصلاح: {e}"))?;

    let mut report = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        report.push('\n');
        report.push_str(stderr.trim());
    }
    // المجمّع يكتب الناتج في ملف مجاور للمصدر: أي ملف جديد في المجلد المؤقت هو الناتج
    let mut fixed = None;
    for entry in std::fs::read_dir(&dir.0).map_err(|e| format!("تعذّرت قراءة ناتج الإصلاح: {e}"))?.flatten() {
        let path = entry.path();
        if path != source && path.is_file() && path.extension() == source.extension() {
            fixed = Some(std::fs::read_to_string(&path).map_err(|e| format!("ناتج الإصلاح ليس نصاً صالحاً: {e}"))?);
        }
    }
    Ok(FixResult { fixed, report, code: output.status.code() })
}
