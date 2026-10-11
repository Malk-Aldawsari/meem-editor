//! كل ما يسأل عنه المحررُ المجمّعَ: وصف اللغة، الفحص بلا تنفيذ، وصف الوحدات، خيارات التشغيل، والإصلاح.
//! المجمّع أداة مستقلة (الأمر meem) والمحرر عميل لها بعقد الأدوات (docs/tools-contract.md في المجمّع).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::files::{validate_name, SOURCE_EXT};
use crate::options::{self, CompilerOption};
use crate::compiler::Meem;
use crate::settings::Settings;
use crate::AppState;

/// أقصى مدة لأمر قصير للمجمّع؛ بعدها تُقتل العملية (لا ينفّذ كود المستخدم، فهذه حماية من تعليقه).
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);

/// محتوى ملف مفتوح في المحرر لم يُحفظ بعد (يخالف ما على القرص).
#[derive(Clone, Debug, Deserialize)]
pub struct Buffer {
    pub name: String,
    pub content: String,
}

/// أمر للمجمّع الذي نجح فحصه (state.compiler.wait() ينتظر الفحص الجاري عند البدء).
fn compiler_command(meem: &Meem, args: &[&str]) -> Result<Command, String> {
    let mut cmd = Command::new(&meem.program);
    cmd.args(args).env("PYTHONUTF8", "1");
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

/// يشغّل أمراً قصيراً للمجمّع مع مهلة، ويرجع مخرجاته.
fn run_compiler(cmd: Command, input: Option<String>) -> Result<std::process::Output, String> {
    run_compiler_within(cmd, input, CHECK_TIMEOUT)
}

/// مهلة بناء ملف تنفيذي (ترجمة وربط): أطول من مهلة الفحص.
const BUILD_TIMEOUT: Duration = Duration::from_secs(180);

fn run_compiler_within(mut cmd: Command, input: Option<String>, limit: Duration) -> Result<std::process::Output, String> {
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
    {
        let (finished, pid) = (Arc::clone(&finished), child.id());
        thread::spawn(move || {
            let step = Duration::from_millis(100);
            let mut waited = Duration::ZERO;
            while waited < limit && !finished.load(Ordering::SeqCst) {
                thread::sleep(step);
                waited += step;
            }
            if !finished.load(Ordering::SeqCst) {
                kill_pid(pid);
            }
        });
    }
    let output = child.wait_with_output();
    finished.store(true, Ordering::SeqCst);
    if let Some(w) = writer {
        let _ = w.join();
    }
    output.map_err(|e| format!("تعذّر تشغيل المجمّع: {e}"))
}

/// مجلد مؤقت يُحذف بكل ما فيه عند الخروج من النطاق (ولو بخطأ).
struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Result<TempDir, String> {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "mce-{tag}-{}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        std::fs::create_dir_all(&dir).map_err(|e| format!("تعذّر إنشاء مجلد مؤقت: {e}"))?;
        Ok(TempDir(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// المحتوى غير المحفوظ للملفات المستوردة: يُكتب كلٌّ في ملف مؤقت، ويُمرَّر للمجمّع بـ
/// `--overlay مسار_الملف_في_المشروع=الملف_المؤقت` (فيقرأ المجمّع المؤقت حيث يحتاج قراءة ذاك).
/// لا نسخة ظل للمشروع ولا كتابة فيه.
struct Overlays {
    _dir: Option<TempDir>,
    args: Vec<String>,
}

fn overlays(project: &Path, buffers: &[Buffer]) -> Result<Overlays, String> {
    if buffers.is_empty() {
        return Ok(Overlays { _dir: None, args: Vec::new() });
    }
    let dir = TempDir::new("overlay")?;
    let mut args = Vec::new();
    for (i, buffer) in buffers.iter().enumerate() {
        validate_name(&buffer.name)?;
        let file = dir.0.join(format!("{i}{SOURCE_EXT}"));
        std::fs::write(&file, buffer.content.as_bytes()).map_err(|e| format!("تعذّرت كتابة المحتوى المؤقت: {e}"))?;
        args.push("--overlay".to_string());
        args.push(format!("{}={}", project.join(&buffer.name).display(), file.display()));
    }
    Ok(Overlays { _dir: Some(dir), args })
}

fn parse_json(output: &std::process::Output, what: &str) -> Result<Value, String> {
    serde_json::from_slice::<Value>(&output.stdout).map_err(|_| {
        let text = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        format!("{what}: {}", text.trim().lines().last().unwrap_or("المجمّع لم يُرجع نتيجة").trim())
    })
}

/// كلمات اللغة وأدوارها وأنواعها ومدمجاتها ومعاملاتها كما يصفها المجمّع (--list-keywords --json).
/// يُستدعى عند الإقلاع وعند تغيير المشروع أو مسار المجمّع.
#[tauri::command]
pub async fn language_info(state: State<'_, AppState>) -> Result<Value, String> {
    let output = run_compiler(compiler_command(&state.compiler.wait()?, &["--list-keywords", "--json"])?, None)?;
    let info = parse_json(&output, "وصف اللغة من المجمّع ليس JSON صالحاً")?;
    if info.get("keywords").is_none() || info.get("builtins").is_none() {
        return Err("وصف اللغة من المجمّع ناقص".into());
    }
    Ok(info)
}

/// بصمة نسخة المجمّع: مسار الأمر ووقت تعديله. تغيّرها يعني أن الخيارات قد تغيّرت (تحديث المجمّع والمحرر مفتوح).
fn compiler_stamp(meem: &Meem) -> Option<String> {
    let modified = std::fs::metadata(&meem.program).and_then(|m| m.modified()).ok()?;
    let nanos = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}|{nanos}", meem.program))
}

/// خيارات التشغيل التي يعلن عنها المجمّع الحالي في مساعدته (meem --help). لا قائمة ثابتة في المحرر:
/// خيار جديد في المجمّع يظهر دون تعديل المحرر. (نص المساعدة ليس من عقد الأدوات؛ انظر README.)
pub fn discover_options(meem: &Meem) -> Result<Vec<CompilerOption>, String> {
    static CACHE: Mutex<Option<(String, Vec<CompilerOption>)>> = Mutex::new(None);
    let stamp = compiler_stamp(meem);
    if let (Some(stamp), Some((cached, options))) = (&stamp, CACHE.lock().unwrap().as_ref()) {
        if cached == stamp {
            return Ok(options.clone());
        }
    }
    let output = run_compiler(compiler_command(meem, &["--help"])?, None)?;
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
    /// الأمر القصير (meem: مجلد المجمّع في PATH الطرفيات التي يفتحها المحرر)، ومساره الكامل ومجلده
    /// لطرفية فُتحت قبل تغيير المجمّع المخصص (فمسارها يشير إلى غيره).
    pub command: String,
    pub program: String,
    pub dir: String,
    /// الخيارات المفعّلة مما يعلن عنه المجمّع الآن، ثم الوسائط الإضافية الحرة.
    pub args: Vec<String>,
}

/// ما يكتبه زر التشغيل في الطرفية لتشغيل ملف: الأمر وخياراته (اسم الملف واقتباسه على الواجهة).
#[tauri::command]
pub async fn run_command(state: State<'_, AppState>, name: String) -> Result<RunCommand, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let meem = state.compiler.wait()?;
    let mut args = options::effective_flags(&settings, &discover_options(&state.compiler.wait()?)?);
    args.extend(options::extra_args(&settings)?);
    Ok(RunCommand { command: "meem".into(), program: meem.program, dir: meem.dir.to_string_lossy().to_string(), args })
}

#[derive(Serialize)]
pub struct RunOptions {
    /// خيارات التشغيل المتاحة للتبديل (عدا ما يديره المحرر).
    pub options: Vec<CompilerOption>,
    /// خيارات «meem build» التي لا تأخذ قيمة (--static، --dynamic ...): تُعرض في نافذة البناء.
    pub build_options: Vec<CompilerOption>,
    /// ما سيُمرَّر عند التشغيل بالإعدادات الحالية.
    pub effective: Vec<String>,
}

#[tauri::command]
pub async fn compiler_options(state: State<'_, AppState>) -> Result<RunOptions, String> {
    let settings = state.settings.lock().unwrap().clone();
    let all = discover_options(&state.compiler.wait()?)?;
    let effective = options::effective_flags(&settings, &all);
    let (build, options): (Vec<_>, Vec<_>) = all.into_iter().partition(|o| o.scope == "build");
    Ok(RunOptions { options, build_options: build.into_iter().filter(|o| !o.takes_value).collect(), effective })
}

/// وسائط «meem build» لملف من المشروع. output: مسار الناتج الكامل (None = بجوار المصدر باسمه بلا امتداد).
/// flags: خيارات بناء اختارها المستخدم، ولا يُقبل منها إلا ما يعلنه المجمّع بلا قيمة.
pub fn build_args(
    name: &str,
    output: Option<&Path>,
    flags: &[String],
    settings: &Settings,
    supported: &[CompilerOption],
) -> Result<Vec<String>, String> {
    let mut args = vec!["build".to_string(), name.to_string()];
    if let Some(output) = output {
        args.push("-o".into());
        args.push(output.to_string_lossy().to_string());
    }
    for flag in flags {
        if !supported.iter().any(|o| o.scope == "build" && !o.takes_value && o.flag == *flag) {
            return Err(format!("خيار البناء '{flag}' لا يعلنه المجمّع الحالي"));
        }
        args.push(flag.clone());
    }
    args.extend(options::build_run_flags(settings, supported));
    args.push("--json".into());
    Ok(args)
}

/// مسار ناتج البناء داخل المشروع: نسبي، لا يخرج من الجذر، وليس مجلداً ولا ملفاً مصدرياً ولا المصدر نفسه.
pub fn build_output(project: &Path, source: &str, output: &str) -> Result<PathBuf, String> {
    let output = output.trim();
    if output.is_empty() {
        return Err("اكتب اسم الملف الناتج".into());
    }
    crate::tree::check_entry_name(output.rsplit('/').next().unwrap_or(output))?;
    if output == source || output.ends_with(SOURCE_EXT) {
        return Err("اسم الناتج لا يكون ملفاً مصدرياً (.م): سيُكتب فوقه".into());
    }
    let path = crate::tree::resolve(project, output, false)?;
    if path.is_dir() {
        return Err(format!("'{output}' مجلد موجود؛ اختر اسماً آخر للناتج"));
    }
    if !path.parent().map(Path::is_dir).unwrap_or(false) {
        return Err("مجلد الناتج غير موجود في المشروع".into());
    }
    Ok(path)
}

/// يبني ملفاً تنفيذياً مستقلاً من ملف محفوظ (meem build --json) ويرجع خرجه كما هو: تشخيصات بصيغة الفحص، ومعها
/// `build` (وصف الناتج، أو null إن فشل). لا يُبنى إلا ما على القرص: الواجهة تحفظ أولاً.
#[tauri::command]
pub async fn build_program(
    state: State<'_, AppState>,
    name: String,
    output: Option<String>,
    flags: Option<Vec<String>>,
) -> Result<Value, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let project = settings.project_path()?;
    let meem = state.compiler.wait()?;
    let target = match output.as_deref().map(str::trim).filter(|o| !o.is_empty()) {
        Some(o) => Some(build_output(&project, &name, o)?),
        None => None,
    };
    let args = build_args(&name, target.as_deref(), &flags.unwrap_or_default(), &settings, &discover_options(&meem)?)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = compiler_command(&meem, &args)?;
    cmd.current_dir(&project);
    let out = run_compiler_within(cmd, None, BUILD_TIMEOUT)?;
    // النتيجة والتشخيصات JSON على stdout (رمز الخروج 0 أو 2)؛ خطأ الاستعمال (رمز 1) نص على stderr
    parse_json(&out, "تعذّر بناء الملف التنفيذي")
}

/// يفحص ملفاً دون تنفيذه ويرجع خرج `meem --check --json` كما هو (التشخيصات، ومعها imports و files).
///
/// * `content`: محتوى المحرر للملف (ولو لم يُحفظ) يُمرَّر عبر stdin؛ None = يُفحص ما على القرص.
/// * `others`: الملفات الأخرى المفتوحة المعدّلة غير المحفوظة، تُمرَّر بـ --overlay ليرى `استورد` ما في المحرر.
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
    let overlay = overlays(&project, &others.unwrap_or_default())?;
    let path = project.join(&name).to_string_lossy().to_string();

    let mut args = vec!["--check", "--json"];
    if content.is_some() {
        args.push("--stdin");
    }
    args.push(path.as_str());
    args.extend(overlay.args.iter().map(String::as_str));
    // الفحص يطابق التشغيل: مع --strict تظهر التحذيرات أخطاءً في المحرر كما ستمنع التنفيذ
    let strict = settings.run_flags.get("--strict").copied().unwrap_or(false)
        && discover_options(&state.compiler.wait()?).map(|o| o.iter().any(|x| x.flag == "--strict")).unwrap_or(false);
    if strict {
        args.push("--strict");
    }
    let output = run_compiler(compiler_command(&state.compiler.wait()?, &args)?, content)?;
    parse_json(&output, "تعذّر الفحص")
}

/// وصف وحدة مستوردة (--list-module --json): دوالها وهياكلها وثوابتها العلنية، للإكمال بعد «وحدة.».
/// `spec` كما كُتب بعد كلمة الاستيراد (اسم، أو مسار مقتبس بلا علامتي التنصيص)، ويُحل من مجلد الملف `name`.
/// null إن لم يجدها المجمّع أو كان فيها خطأ (العقد: الخرج عندئذ بصيغة الفحص وفيه diagnostics).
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
    let overlay = overlays(&project, &others.unwrap_or_default())?;
    let dir = project.join(&name).parent().map(Path::to_path_buf).unwrap_or_else(|| project.clone());
    let mut args = vec!["--list-module", spec.as_str(), "--json"];
    args.extend(overlay.args.iter().map(String::as_str));
    let mut cmd = compiler_command(&state.compiler.wait()?, &args)?;
    cmd.current_dir(&dir);
    let output = run_compiler(cmd, None)?;
    let Ok(mut info) = serde_json::from_slice::<Value>(&output.stdout) else { return Ok(Value::Null) };
    if info.get("diagnostics").is_some() {
        return Ok(Value::Null);
    }
    // المجمّع لا يطبّق --overlay على --list-module (يصف ما على القرص): إن كانت الوحدة ملفاً مفتوحاً معدّلاً
    // تُوصف نسخته المؤقتة بمسارها، وتبقى باسمها
    let resolved = info.get("file").and_then(Value::as_str).map(PathBuf::from);
    let unsaved = overlay.args.iter().filter_map(|a| a.split_once('=')).find(|(target, _)| resolved.as_deref() == Some(Path::new(target)));
    if let Some((_, temp)) = unsaved {
        let fresh = run_compiler(compiler_command(&state.compiler.wait()?, &["--list-module", temp, "--json"])?, None)?;
        if let Ok(mut described) = serde_json::from_slice::<Value>(&fresh.stdout) {
            if described.get("diagnostics").is_none() {
                for key in ["module", "file"] {
                    if let (Some(object), Some(value)) = (described.as_object_mut(), info.get(key)) {
                        object.insert(key.into(), value.clone());
                    }
                }
                info = described;
            }
        }
    }
    Ok(info)
}

/// الوحدات التي يجدها «استورد اسم» من الملف `name` (--list-modules --json): القياسية، وما بجواره، ومكتبات/، و MEEM_PATH.
#[tauri::command]
pub async fn available_modules(state: State<'_, AppState>, name: String) -> Result<Value, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let path = settings.project_path()?.join(&name).to_string_lossy().to_string();
    let output = run_compiler(compiler_command(&state.compiler.wait()?, &["--list-modules", path.as_str(), "--json"])?, None)?;
    parse_json(&output, "تعذّر سرد الوحدات")
}

#[derive(Serialize)]
pub struct FixResult {
    /// النص بعد الإصلاح؛ None إن لم يكتب المجمّع ملفاً (لا صيغ قديمة، أو في الكود أخطاء).
    pub fixed: Option<String>,
    /// ما طبعه المجمّع: قائمة ما أُصلح وما تُرك، أو الأخطاء التي منعت الإصلاح.
    pub report: String,
    pub code: Option<i32>,
}

/// يضع نسخة من ملف من ملفات البرنامج في المجلد المؤقت بمساره النسبي نفسه.
fn mirror(project: &Path, temp: &Path, path: &Path) {
    if let Ok(relative) = path.strip_prefix(project) {
        let target = temp.join(relative);
        if let Some(dir) = target.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::copy(path, target);
    }
}

/// «إصلاح الصيغة القديمة»: `--fix` يكتب ناتجه ملفاً بجوار المصدر، فلا يُشغَّل على ملف المشروع. تُنسخ ملفات
/// البرنامج وحدها (القائمة files من فحص الملف) إلى مجلد مؤقت بمساراتها النسبية، ويُكتب فوقها محتوى المحرر،
/// ويجري الإصلاح هناك ثم يُحذف المجلد. لا يُكتب شيء في مجلد المشروع ولا يُمسّ الأصل؛ الواجهة تطبّق النص الناتج
/// على المحرر كتعديل واحد قابل للتراجع.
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

    // ملفات البرنامج: ما يستورده هذا الملف مباشرة وغير مباشرة (بمحتوى المحرر الحالي)
    let overlay = overlays(&project, &buffers)?;
    let path = project.join(&name).to_string_lossy().to_string();
    let mut args = vec!["--check", "--json", "--stdin", path.as_str()];
    args.extend(overlay.args.iter().map(String::as_str));
    let checked = run_compiler(compiler_command(&state.compiler.wait()?, &args)?, Some(content.clone()))?;
    let files: Vec<PathBuf> = serde_json::from_slice::<Value>(&checked.stdout)
        .ok()
        .and_then(|v| v.get("files").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|f| f.get("path").and_then(Value::as_str).map(PathBuf::from))
        .collect();

    let temp = TempDir::new("fix")?;
    for file in &files {
        mirror(&project, &temp.0, file);
    }
    buffers.push(Buffer { name: name.clone(), content });
    for buffer in &buffers {
        validate_name(&buffer.name)?;
        let target = temp.0.join(&buffer.name);
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir).map_err(|e| format!("تعذّر تجهيز نسخة الإصلاح: {e}"))?;
        }
        std::fs::write(&target, buffer.content.as_bytes()).map_err(|e| format!("تعذّر تجهيز نسخة الإصلاح: {e}"))?;
    }
    let source = temp.0.join(&name);
    let dir = source.parent().map(Path::to_path_buf).unwrap_or_else(|| temp.0.clone());
    let listing = |dir: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect()).unwrap_or_default()
    };
    let before = listing(&dir);

    let file_name = source.file_name().and_then(|n| n.to_str()).unwrap_or(&name).to_string();
    let mut cmd = compiler_command(&state.compiler.wait()?, &["--fix", file_name.as_str()])?;
    cmd.current_dir(&dir);
    let output = run_compiler(cmd, None)?;

    let mut report = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.trim().is_empty() {
        report.push('\n');
        report.push_str(stderr.trim());
    }
    // المجمّع يكتب الناتج في ملف مجاور للمصدر: أي ملف جديد بجانبه هو الناتج
    let mut fixed = None;
    for path in listing(&dir) {
        if !before.contains(&path) && path.extension() == source.extension() {
            fixed = Some(std::fs::read_to_string(&path).map_err(|e| format!("ناتج الإصلاح ليس نصاً صالحاً: {e}"))?);
        }
    }
    Ok(FixResult { fixed, report, code: output.status.code() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsaved_buffers_become_overlay_arguments_outside_the_project() {
        let project = std::env::temp_dir().join(format!("mce-project-{}", std::process::id()));
        let buffers = vec![
            Buffer { name: "مكتبه.م".into(), content: "محتوى غير محفوظ".into() },
            Buffer { name: "ادوات/قياس.م".into(), content: "آخر".into() },
        ];
        let overlay = overlays(&project, &buffers).unwrap();
        assert_eq!(overlay.args.len(), 4);
        assert_eq!(overlay.args[0], "--overlay");
        let (target, file) = overlay.args[1].split_once('=').unwrap();
        assert_eq!(Path::new(target), project.join("مكتبه.م"));
        assert_eq!(std::fs::read_to_string(file).unwrap(), "محتوى غير محفوظ");
        assert!(!Path::new(file).starts_with(&project), "الملف المؤقت خارج المشروع");
        assert!(overlay.args[3].starts_with(&format!("{}=", project.join("ادوات/قياس.م").display())));
        // لا شيء كُتب في المشروع، والمؤقت يُحذف مع زوال القيمة
        assert!(!project.exists());
        let file = file.to_string();
        drop(overlay);
        assert!(!Path::new(&file).exists());
        assert!(overlays(&project, &[]).unwrap().args.is_empty());
        assert!(overlays(&project, &[Buffer { name: "../خارج.م".into(), content: String::new() }]).is_err());
    }

    #[test]
    fn build_arguments_and_output_stay_inside_the_project() {
        let supported = options::parse_options("خيارات التشغيل:\n  --strict   خطأ\n  --debug-mem   ذاكرة\nخيارات البناء:\n  --static   ساكن\n  --target هدف   هدف\n");
        let mut settings = Settings::default();
        let args = |output: Option<&Path>, flags: &[&str], settings: &Settings| {
            build_args("ادوات/س.م", output, &flags.iter().map(|f| f.to_string()).collect::<Vec<_>>(), settings, &supported)
        };
        assert_eq!(args(None, &[], &settings).unwrap(), ["build", "ادوات/س.م", "--json"]);
        settings.run_flags.insert("--strict".into(), true);
        settings.run_flags.insert("--debug-mem".into(), true);
        // خيارات التطوير لا تدخل ملفاً تنفيذياً، وخيار البناء يُقبل إن أعلنه المجمّع بلا قيمة
        assert_eq!(
            args(Some(Path::new("/مشروع/ناتج")), &["--static"], &settings).unwrap(),
            ["build", "ادوات/س.م", "-o", "/مشروع/ناتج", "--static", "--strict", "--json"]
        );
        assert!(args(None, &["--target"], &settings).is_err(), "خيار يأخذ قيمة");
        assert!(args(None, &["--strict"], &settings).is_err(), "خيار تشغيل ليس خيار بناء");
        assert!(args(None, &["-o"], &settings).is_err());

        let dir = std::env::temp_dir().join(format!("mce-build-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ادوات")).unwrap();
        let ok = build_output(&dir, "س.م", "ادوات/برنامج").unwrap();
        assert!(ok.ends_with("ادوات/برنامج") && ok.starts_with(dir.canonicalize().unwrap()));
        for bad in ["", "  ", "../خارج", "/tmp/خارج", "س.م", "ادوات/آخر.م", "ادوات", "غائب/برنامج", "-o", "ا:ب"] {
            assert!(build_output(&dir, "س.م", bad).is_err(), "{bad:?}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
