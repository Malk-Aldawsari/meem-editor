//! وصف اللغة والفحص بلا تنفيذ: كلاهما يُطلب من المجمّع نفسه (مصدر واحد للحقيقة).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::State;

use crate::files::{validate_name, SOURCE_EXT};
use crate::overlay::Buffer;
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

#[cfg(unix)]
fn kill_pid(pid: u32) {
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGKILL);
    }
}

#[cfg(windows)]
fn kill_pid(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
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
            kill_pid(pid);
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

/// خيارات التشغيل التي يعلن عنها المجمّع الحالي في نص مساعدته (--help).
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
    let output = compiler_command(settings, &["--help"])?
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
pub struct RunCommand {
    /// الأمر الذي يُكتب في الطرفية (meem، أو مساره من الإعدادات).
    pub command: String,
    /// الخيارات المفعّلة مما يعلن عنه المجمّع الآن، ثم الوسائط الإضافية الحرة.
    pub args: Vec<String>,
}

/// ما يكتبه زر التشغيل في الطرفية لتشغيل ملف: الأمر وخياراته (اسم الملف واقتباسه على الواجهة).
#[tauri::command]
pub async fn run_command(state: State<'_, AppState>, name: String) -> Result<RunCommand, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let mut args = options::effective_flags(&settings, &discover_options(&settings)?);
    args.extend(options::extra_args(&settings)?);
    let command = settings.meem_path.clone().filter(|p| !p.trim().is_empty()).unwrap_or_else(|| "meem".into());
    Ok(RunCommand { command, args })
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

/// يشغّل أمراً قصيراً للمجمّع (فحص، وصف وحدة، إصلاح) مع مهلة، ويرجع مخرجاته.
fn run_compiler(mut cmd: Command, input: Option<String>) -> Result<std::process::Output, String> {
    cmd.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))?;
    let writer = input.map(|text| {
        let mut stdin = child.stdin.take().expect("stdin piped");
        thread::spawn(move || {
            let _ = stdin.write_all(text.as_bytes());
        })
    });
    let finished = Arc::new(AtomicBool::new(false));
    kill_after_timeout(child.id(), Arc::clone(&finished));
    let output = child.wait_with_output();
    finished.store(true, Ordering::SeqCst);
    if let Some(w) = writer {
        let _ = w.join();
    }
    output.map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))
}

/// يفحص ملفاً دون تنفيذه ويرجع كائن التشخيصات كما يطبعه المجمّع (--check --json).
///
/// * `content`: محتوى المحرر للملف (ولو لم يُحفظ) يُمرَّر عبر stdin؛ None = يُفحص ما على القرص.
/// * `others`: الملفات الأخرى المفتوحة المعدّلة غير المحفوظة. الفحص يجري في نسخة ظلّ للمشروع
///   فيها هذا المحتوى، فيرى `استورد` ما في المحرر لا آخر نسخة محفوظة. لا يُكتب شيء في المشروع.
#[tauri::command]
pub async fn check_code(
    state: State<'_, AppState>,
    name: String,
    content: Option<String>,
    others: Option<Vec<Buffer>>,
) -> Result<Value, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let project = settings.project_path()?;
    let mut overlay = state.overlay.lock().unwrap();
    let root = overlay.prepare(&project, &others.unwrap_or_default())?;
    let path = root.join(&name).to_string_lossy().to_string();

    // الفحص يطابق التشغيل: مع --strict تظهر التحذيرات أخطاءً في المحرر كما ستمنع التنفيذ
    let mut args = vec!["--check", "--json"];
    if content.is_some() {
        args.push("--stdin");
    }
    args.push(path.as_str());
    let strict = settings.run_flags.get("--strict").copied().unwrap_or(false)
        && discover_options(&settings).map(|o| o.iter().any(|x| x.flag == "--strict")).unwrap_or(false);
    if strict {
        args.push("--strict");
    }
    let output = run_compiler(compiler_command(&settings, &args)?, content)?;
    serde_json::from_slice::<Value>(&output.stdout).map_err(|_| {
        let text = String::from_utf8_lossy(&output.stderr);
        format!("تعذّر الفحص: {}", text.lines().last().unwrap_or("المجمّع لم يُرجع نتيجة").trim())
    })
}

/// وصف وحدة مستوردة (--list-module --json): دوالها وهياكلها وثوابتها العلنية، للإكمال بعد «وحدة.».
/// `spec` كما كُتب بعد كلمة الاستيراد (اسم، أو مسار مقتبس بلا علامتي التنصيص)، ويُحل نسبةً إلى مجلد
/// الملف `name` في نسخة الظل (فيرى الوحدات المعدّلة غير المحفوظة). null إن لم يجدها المجمّع.
#[tauri::command]
pub async fn module_info(
    state: State<'_, AppState>,
    name: String,
    spec: String,
    others: Option<Vec<Buffer>>,
) -> Result<Value, String> {
    validate_name(&name)?;
    if spec.starts_with('-') || spec.chars().any(char::is_control) {
        return Err("اسم وحدة غير صالح".into());
    }
    let settings = state.settings.lock().unwrap().clone();
    let project = settings.project_path()?;
    let mut overlay = state.overlay.lock().unwrap();
    let root = overlay.prepare(&project, &others.unwrap_or_default())?;
    let dir = root.join(&name).parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone());

    let mut cmd = compiler_command(&settings, &["--list-module", spec.as_str(), "--json"])?;
    cmd.current_dir(&dir);
    let output = run_compiler(cmd, None)?;
    let Ok(mut info) = serde_json::from_slice::<Value>(&output.stdout) else { return Ok(Value::Null) };
    // مسار الملف يُعاد نسبياً للمشروع (لا مسار نسخة الظل)، أو يبقى مطلقاً لوحدة من خارجه
    let file = info.get("file").and_then(Value::as_str).map(PathBuf::from);
    if let (Some(file), Some(object)) = (file, info.as_object_mut()) {
        match file.strip_prefix(&root) {
            Ok(relative) => {
                object.insert("file".into(), Value::String(relative.to_string_lossy().replace('\\', "/")));
                object.insert("in_project".into(), Value::Bool(true));
            }
            Err(_) => {
                object.insert("in_project".into(), Value::Bool(false));
            }
        }
    }
    Ok(info)
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ModuleCandidate {
    /// ما يُكتب بعد كلمة الاستيراد: اسم، أو مسار نسبي بين علامتي تنصيص.
    pub spec: String,
    /// الاسم الذي تُعرف به الوحدة بعد الاستيراد.
    pub module: String,
    /// الملف في المشروع.
    pub file: String,
}

/// المجلدات التي يبحث فيها المجمّع عن وحدة باسم غير مقتبس، كما يذكرها هو حين لا يجد وحدة:
/// نسأله عن اسم لا وجود له ونقرأ من رسالته المسارات التي جرّبها («س.م»، «مكتبات/س.م» ...).
/// يرجع بادئات المسارات ("" = مجلد الملف نفسه).
pub fn search_prefixes(message: &str, probe: &str) -> Vec<String> {
    let needle = format!("{probe}{SOURCE_EXT}");
    let mut prefixes = Vec::new();
    for (at, _) in message.match_indices(&needle) {
        let before = &message[..at];
        let start = before
            .rfind(|c: char| c.is_whitespace() || matches!(c, '،' | ',' | ':' | '\'' | '"' | '(' | '«'))
            .map(|i| i + before[i..].chars().next().map_or(1, char::len_utf8))
            .unwrap_or(0);
        let prefix = before[start..].to_string();
        if !prefix.starts_with('/') && !prefix.contains("..") && !prefixes.contains(&prefix) {
            prefixes.push(prefix);
        }
    }
    prefixes
}

/// الوحدات التي يمكن استيرادها من الملف `name`: ملفات المشروع في المجلدات التي يبحث فيها المجمّع
/// (بالاسم)، وبقية ملفات مجلده وما تحته (بمسار مقتبس). وحدات المكتبة القياسية لا يعدّدها المجمّع بعد.
#[tauri::command]
pub async fn available_modules(state: State<'_, AppState>, name: String) -> Result<Vec<ModuleCandidate>, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let project = settings.project_path()?;
    let probe = "وحدة_لا_وجود_لها_يسأل_عنها_المحرر";
    let output = run_compiler(compiler_command(&settings, &["--list-module", probe, "--json"])?, None)?;
    let mut message = String::from_utf8_lossy(&output.stdout).to_string();
    message.push_str(&String::from_utf8_lossy(&output.stderr));
    Ok(module_candidates(&crate::files::project_sources(&project), &name, &search_prefixes(&message, probe)))
}

/// (منطق available_modules بلا تشغيل: ملفات المشروع + الملف الحالي + بادئات البحث ← المرشحات.)
pub fn module_candidates(sources: &[String], current: &str, prefixes: &[String]) -> Vec<ModuleCandidate> {
    let dir = current.rsplit_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_default();
    let stem = |file: &str| file.rsplit('/').next().unwrap_or(file).trim_end_matches(SOURCE_EXT).to_string();
    let mut out: Vec<ModuleCandidate> = Vec::new();
    // بالاسم: مجلد الملف نفسه (البادئة الفارغة)، ثم المجلدات المسمّاة (مكتبات/) في مجلد الملف — وهو جذر
    // برنامجه إن شُغّل هو — ثم في جذر المشروع (إن كان الملف مكتبة في مجلد فرعي لبرنامج في الجذر)
    let mut bases: Vec<String> = Vec::new();
    for prefix in prefixes {
        for base in [format!("{dir}{prefix}"), prefix.clone()] {
            if !(prefix.is_empty() && base.is_empty() && !dir.is_empty()) && !bases.contains(&base) {
                bases.push(base);
            }
        }
    }
    for base in &bases {
        for file in sources {
            let Some(rest) = file.strip_prefix(base.as_str()) else { continue };
            if rest.contains('/') || file == current || out.iter().any(|c| c.module == stem(file)) {
                continue;
            }
            out.push(ModuleCandidate { spec: stem(file), module: stem(file), file: file.clone() });
        }
    }
    // بمسار مقتبس: ما تحت مجلد الملف في مجلدات فرعية
    for file in sources {
        let Some(rest) = file.strip_prefix(dir.as_str()) else { continue };
        if rest.contains('/') && !out.iter().any(|c| &c.file == file) {
            let path = rest.trim_end_matches(SOURCE_EXT);
            out.push(ModuleCandidate { spec: format!("\"{path}\""), module: stem(file), file: file.clone() });
        }
    }
    out
}

#[derive(Serialize)]
pub struct FixResult {
    /// النص بعد الإصلاح؛ None إن لم يكتب المجمّع ملفاً (لا صيغ قديمة، أو في الكود أخطاء).
    pub fixed: Option<String>,
    /// ما طبعه المجمّع: قائمة ما أُصلح وما تُرك، أو الأخطاء التي منعت الإصلاح.
    pub report: String,
    pub code: Option<i32>,
}

/// «إصلاح الصيغة القديمة»: يشغّل `--fix` على الملف في نسخة الظل (فيها محتوى المحرر، وبجواره ما
/// يستورده)، ثم يقرأ الملف الذي كتبه المجمّع بجانبه ويحذفه. لا يُكتب شيء في مجلد المشروع ولا يُمسّ
/// الملف الأصلي؛ الواجهة تطبّق النص الناتج على المحرر كتعديل واحد قابل للتراجع.
#[tauri::command]
pub async fn fix_code(
    state: State<'_, AppState>,
    name: String,
    content: String,
    others: Option<Vec<Buffer>>,
) -> Result<FixResult, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let project = settings.project_path()?;
    let mut buffers = others.unwrap_or_default();
    buffers.retain(|b| b.name != name);
    buffers.push(Buffer { name: name.clone(), content });
    let mut overlay = state.overlay.lock().unwrap();
    let root = overlay.prepare(&project, &buffers)?;
    let source = root.join(&name);
    let dir = source.parent().map(Path::to_path_buf).unwrap_or_else(|| root.clone());
    let listing = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect()).unwrap_or_default()
    };
    let before = listing(&dir);

    let file_name = source.file_name().and_then(|n| n.to_str()).unwrap_or(&name).to_string();
    let mut cmd = compiler_command(&settings, &["--fix", file_name.as_str()])?;
    cmd.current_dir(&dir);
    let output = run_compiler(cmd, None)?;

    let mut report = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        report.push('\n');
        report.push_str(stderr.trim());
    }
    // المجمّع يكتب الناتج في ملف مجاور للمصدر: أي ملف جديد بجانبه هو الناتج، ويُحذف بعد قراءته
    let mut fixed = None;
    for path in listing(&dir) {
        if !before.contains(&path) {
            if path.extension() == source.extension() {
                fixed = Some(std::fs::read_to_string(&path).map_err(|e| format!("ناتج الإصلاح ليس نصاً صالحاً: {e}"))?);
            }
            let _ = std::fs::remove_file(&path);
        }
    }
    Ok(FixResult { fixed, report, code: output.status.code() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_search_dirs_from_the_compiler_not_found_message() {
        let message = "[خطأ دلالي] ‏وصف‏.م - الوحدة 'س_س' غير موجودة\n  ملاحظة: بُحث عنها في: المكتبة القياسية، س_س.م، مكتبات/س_س.م\n";
        assert_eq!(search_prefixes(message, "س_س"), ["", "مكتبات/"]);
        assert_eq!(search_prefixes("بُحث في: /usr/lib/س_س.م، ../س_س.م، 'س_س.م'", "س_س"), [""]);
        assert!(search_prefixes("لا شيء", "س_س").is_empty());
    }

    #[test]
    fn lists_importable_modules_for_a_file() {
        let sources: Vec<String> = ["رئيسي.م", "مكتبه.م", "ادوات/قياس.م", "ادوات/هندسة.م", "ادوات/عميق/س.م", "مكتبات/مشتركة.م", "مكتبات/مكتبه.م"]
            .iter().map(|s| s.to_string()).collect();
        let prefixes = vec![String::new(), "مكتبات/".to_string()];
        let got = module_candidates(&sources, "رئيسي.م", &prefixes);
        let specs: Vec<&str> = got.iter().map(|c| c.spec.as_str()).collect();
        // بجوار الملف أولاً (يغلب مكتبات/ عند تطابق الاسم)، ثم مكتبات/، ثم ما تحت مجلده بمسار مقتبس
        // (ومنه الملف المحجوب في مكتبات/: لا يوصل إليه إلا بمساره)
        assert_eq!(specs, ["مكتبه", "مشتركة", "\"ادوات/قياس\"", "\"ادوات/هندسة\"", "\"ادوات/عميق/س\"", "\"مكتبات/مكتبه\""]);
        assert_eq!(got[0].file, "مكتبه.م");
        // من ملف في مجلد فرعي: جيرانه بالاسم، ومكتبات/ من جذر المشروع
        let nested = module_candidates(&sources, "ادوات/هندسة.م", &prefixes);
        let specs: Vec<&str> = nested.iter().map(|c| c.spec.as_str()).collect();
        assert_eq!(specs, ["قياس", "مشتركة", "مكتبه", "\"عميق/س\""]);
        assert!(nested.iter().all(|c| c.file != "ادوات/هندسة.م"));
        // مكتبات/ بجوار الملف (جذر برنامجه حين يُشغَّل هو) قبل مكتبات/ في جذر المشروع
        let mut more = sources.clone();
        more.push("ادوات/مكتبات/قريبة.م".to_string());
        let specs: Vec<String> = module_candidates(&more, "ادوات/هندسة.م", &prefixes).into_iter().map(|c| c.spec).collect();
        assert_eq!(&specs[..4], ["قياس", "قريبة", "مشتركة", "مكتبه"]);
    }
}
