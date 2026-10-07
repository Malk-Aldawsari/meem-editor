//! وصف اللغة والفحص بلا تنفيذ: كلاهما يُطلب من المجمّع نفسه (مصدر واحد للحقيقة).

use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use serde_json::Value;
use tauri::State;

use crate::files::validate_name;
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
    let mut child = compiler_command(&settings, &["--check", "--json", "--stdin", &name])?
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
    let pid = child.id();
    {
        let finished = Arc::clone(&finished);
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

    let output = child.wait_with_output();
    finished.store(true, Ordering::SeqCst);
    let _ = writer.join();
    let output = output.map_err(|e| format!("تعذّر الفحص: {e}"))?;

    serde_json::from_slice::<Value>(&output.stdout).map_err(|_| {
        let text = String::from_utf8_lossy(&output.stderr);
        format!("تعذّر الفحص: {}", text.lines().last().unwrap_or("المجمّع لم يُرجع نتيجة").trim())
    })
}
