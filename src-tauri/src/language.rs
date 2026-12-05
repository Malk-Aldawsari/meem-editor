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
    let mut child = cmd.spawn().map_err(|e| format!("Could not run the compiler: {e}"))?;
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
    output.map_err(|e| format!("Could not run the compiler: {e}"))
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
        std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create a temporary folder: {e}"))?;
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
        std::fs::write(&file, buffer.content.as_bytes()).map_err(|e| format!("Could not write the temporary content: {e}"))?;
        args.push("--overlay".to_string());
        args.push(format!("{}={}", project.join(&buffer.name).display(), file.display()));
    }
    Ok(Overlays { _dir: Some(dir), args })
}

/// سطر الخطأ من خرج نصي للمجمّع (خطأ استعمال أو خطأ ملف، على stderr منذ 0.5.2 وعلى stdout قبله): أول سطر يبدأ
/// بـ «خطأ» أو «[خطأ»، لا سطر «للمساعدة» أو «تلميح» الذي يليه؛ وإلا آخر سطر.
fn failure_line(text: &str) -> &str {
    let lines = || text.lines().map(str::trim).filter(|l| !l.is_empty());
    lines()
        // منذ 0.18:  «error: an unknown option: --bogus»  و«[file error] ...»  و«[semantic error E0138] ...»
        .find(|l| l.starts_with("error") || (l.starts_with('[') && l.split(']').next().is_some_and(|tag| tag.contains("error"))))
        .or_else(|| lines().last())
        .unwrap_or("the compiler returned no result")
}

/// JSON الأدوات يُقرأ من stdout وحده؛ إن لم يكن JSON فالرسالة من النص على stdout و stderr معاً.
fn parse_json(output: &std::process::Output, what: &str) -> Result<Value, String> {
    serde_json::from_slice::<Value>(&output.stdout).map_err(|_| {
        let text = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        format!("{what}: {}", failure_line(&text))
    })
}

/// كلمات اللغة وأدوارها وأنواعها ومدمجاتها ومعاملاتها كما يصفها المجمّع (--list-keywords --json).
/// يُستدعى عند الإقلاع وعند تغيير المشروع أو مسار المجمّع.
#[tauri::command]
pub async fn language_info(state: State<'_, AppState>) -> Result<Value, String> {
    let output = run_compiler(compiler_command(&state.compiler.wait()?, &["--list-keywords", "--json"])?, None)?;
    let info = parse_json(&output, "The language description from the compiler is not valid JSON")?;
    if info.get("keywords").is_none() || info.get("builtins").is_none() {
        return Err("The language description from the compiler is incomplete".into());
    }
    Ok(info)
}

/// بصمة نسخة المجمّع: مسار الأمر ووقت تعديله. تغيّرها يعني أن الخيارات قد تغيّرت (تحديث المجمّع والمحرر مفتوح).
fn compiler_stamp(meem: &Meem) -> Option<String> {
    let modified = std::fs::metadata(&meem.program).and_then(|m| m.modified()).ok()?;
    let nanos = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}|{nanos}", meem.program))
}

/// ما يعلنه المجمّع الحالي: ميزاته (features في وصف اللغة) وخياراته، ومن أين أُخذت الخيارات.
#[derive(Clone, Debug)]
pub struct Discovered {
    pub options: Vec<CompilerOption>,
    pub features: Vec<String>,
    /// "list-options" (meem --list-options --json) أو "help" (محلل نص meem --help، لمجمّع لا يعلن الميزة).
    pub source: &'static str,
}

impl Discovered {
    pub fn has(&self, feature: &str) -> bool {
        self.features.iter().any(|f| f == feature)
    }
}

fn features_of(meem: &Meem) -> Vec<String> {
    let Ok(cmd) = compiler_command(meem, &["--list-keywords", "--json"]) else { return Vec::new() };
    let Ok(output) = run_compiler(cmd, None) else { return Vec::new() };
    let Ok(info) = serde_json::from_slice::<Value>(&output.stdout) else { return Vec::new() };
    info.get("features")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter_map(|f| f.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// خيارات المجمّع الحالي وميزاته، بلا ذاكرة مؤقتة. لا قائمة ثابتة في المحرر: خيار جديد في المجمّع يظهر دون تعديل
/// المحرر. المصدر `--list-options --json` (من عقد الأدوات) حين يعلن المجمّع الميزة list-options؛ وإلا، أو إن لم يكن
/// خرجه بالشكل المعلن، محلل نص `--help` (وهو ليس من العقد؛ انظر README).
pub fn discover_fresh(meem: &Meem) -> Result<Discovered, String> {
    let features = features_of(meem);
    if features.iter().any(|f| f == "list-options") {
        let output = run_compiler(compiler_command(meem, &["--list-options", "--json"])?, None)?;
        let listed = serde_json::from_slice::<Value>(&output.stdout).ok().and_then(|v| options::options_from_json(&v));
        if let Some(options) = listed {
            return Ok(Discovered { options, features, source: "list-options" });
        }
    }
    let output = run_compiler(compiler_command(meem, &["--help"])?, None)?;
    let mut usage = String::from_utf8_lossy(&output.stdout).to_string();
    usage.push('\n');
    usage.push_str(&String::from_utf8_lossy(&output.stderr));
    Ok(Discovered { options: options::parse_options(&usage), features, source: "help" })
}

/// كـ discover_fresh، محفوظاً ما دام منفِّذ المجمّع لم يتغيّر.
pub fn discover(meem: &Meem) -> Result<Discovered, String> {
    static CACHE: Mutex<Option<(String, Discovered)>> = Mutex::new(None);
    let stamp = compiler_stamp(meem);
    if let (Some(stamp), Some((cached, found))) = (&stamp, CACHE.lock().unwrap().as_ref()) {
        if cached == stamp {
            return Ok(found.clone());
        }
    }
    let found = discover_fresh(meem)?;
    if let Some(stamp) = stamp {
        *CACHE.lock().unwrap() = Some((stamp, found.clone()));
    }
    Ok(found)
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
    let mut args = options::effective_flags(&settings, &discover(&meem)?.options);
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
    /// وصف خيار «محسّن» إن أعلن المجمّع build-o0 أو build-opt، وإلا null فلا يُعرض.
    pub optimize: Option<String>,
    /// «محسّن» مفعّل افتراضياً وإلغاؤه يمرّر ‎-O0‎ (build-o0، منذ 0.6.0)؛ وإلا غير مفعّل وتفعيله يمرّر ‎-O‎ (build-opt).
    pub optimize_default: bool,
    /// وصف ‎--cpu=native‎ من المجمّع إن أعلنه (الميزة cpu-native وقائمة الخيارات): خيار دائم في الإعدادات.
    pub cpu_native: Option<String>,
    /// مصدر الخيارات: "list-options" أو "help".
    pub source: &'static str,
}

#[tauri::command]
pub async fn compiler_options(state: State<'_, AppState>) -> Result<RunOptions, String> {
    let settings = state.settings.lock().unwrap().clone();
    let found = discover(&state.compiler.wait()?)?;
    let effective = options::effective_flags(&settings, &found.options);
    let described = |flag: &str| found.options.iter().find(|o| o.scope == "build" && o.flag == flag).map(|o| o.description.clone());
    let optimize_default = found.has(options::OPTIMIZE_OFF_FEATURE);
    let optimize = if optimize_default {
        Some(described(options::OPTIMIZE_OFF).unwrap_or_default())
    } else if found.has(options::OPTIMIZE_FEATURE) {
        Some(described(options::OPTIMIZE).unwrap_or_default())
    } else {
        None
    };
    let cpu_native = if found.has(options::CPU_NATIVE_FEATURE) { described(options::CPU_NATIVE) } else { None };
    let source = found.source;
    let (build, options): (Vec<_>, Vec<_>) = found.options.into_iter().partition(|o| o.scope == "build");
    let own = [options::OPTIMIZE, options::OPTIMIZE_OFF, options::CPU_NATIVE];
    let build_options = build.into_iter().filter(|o| !o.takes_value && !own.contains(&o.flag.as_str())).collect();
    Ok(RunOptions { options, build_options, effective, optimize, optimize_default, cpu_native, source })
}

/// وسائط «meem build» لملف من المشروع. output: مسار الناتج الكامل (None = بجوار المصدر باسمه بلا امتداد).
/// flags: خيارات بناء اختارها المستخدم، ولا يُقبل منها إلا ما يعلنه المجمّع بلا قيمة؛ و‎-O‎ يُقبل مع الميزة build-opt
/// و‎-O0‎ مع build-o0. و‎--cpu=native‎ يُمرَّر من الإعدادات (لا من flags) إن فعّله المستخدم وأعلنه المجمّع.
pub fn build_args(
    name: &str,
    output: Option<&Path>,
    flags: &[String],
    settings: &Settings,
    found: &Discovered,
) -> Result<Vec<String>, String> {
    let supported = &found.options;
    let mut args = vec!["build".to_string(), name.to_string()];
    if let Some(output) = output {
        args.push("-o".into());
        args.push(output.to_string_lossy().to_string());
    }
    for flag in flags {
        let declared = if flag == options::OPTIMIZE {
            found.has(options::OPTIMIZE_FEATURE)
        } else if flag == options::OPTIMIZE_OFF {
            found.has(options::OPTIMIZE_OFF_FEATURE)
        } else if flag == options::CPU_NATIVE {
            false
        } else {
            supported.iter().any(|o| o.scope == "build" && !o.takes_value && o.flag == *flag)
        };
        if !declared {
            return Err(format!("The current compiler does not declare the build option '{flag}'"));
        }
        args.push(flag.clone());
    }
    let cpu_native = found.has(options::CPU_NATIVE_FEATURE)
        && supported.iter().any(|o| o.scope == "build" && o.flag == options::CPU_NATIVE)
        && settings.run_flags.get(options::CPU_NATIVE).copied().unwrap_or(false);
    if cpu_native {
        args.push(options::CPU_NATIVE.into());
    }
    args.extend(options::build_run_flags(settings, supported));
    args.push("--json".into());
    Ok(args)
}

/// مسار ناتج البناء داخل المشروع: نسبي، لا يخرج من الجذر، وليس مجلداً ولا ملفاً مصدرياً ولا المصدر نفسه.
pub fn build_output(project: &Path, source: &str, output: &str) -> Result<PathBuf, String> {
    let output = output.trim();
    if output.is_empty() {
        return Err("Type the output file name".into());
    }
    crate::tree::check_entry_name(output.rsplit('/').next().unwrap_or(output))?;
    if output == source || output.ends_with(SOURCE_EXT) {
        return Err("The output cannot be a source file (.me): it would be overwritten".into());
    }
    let path = crate::tree::resolve(project, output, false)?;
    if path.is_dir() {
        return Err(format!("'{output}' is an existing folder; choose another output name"));
    }
    if !path.parent().map(Path::is_dir).unwrap_or(false) {
        return Err("The output folder does not exist in the project".into());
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
    let args = build_args(&name, target.as_deref(), &flags.unwrap_or_default(), &settings, &discover(&meem)?)?;
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut cmd = compiler_command(&meem, &args)?;
    cmd.current_dir(&project);
    let out = run_compiler_within(cmd, None, BUILD_TIMEOUT)?;
    // النتيجة والتشخيصات JSON على stdout (رمز الخروج 0 أو 2)؛ خطأ الاستعمال (رمز 1) نص على stderr
    parse_json(&out, "Could not build the executable")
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
    // الفحص يطابق التشغيل: خيارات التشغيل المفعّلة تُمرَّر إليه، فتظهر في المحرر أخطاء --strict و--no-unsafe
    // و--no-system و--no-default-allocator ... كما ستمنع التنفيذ
    let meem = state.compiler.wait()?;
    let flags = discover(&meem).map(|found| check_flags(&settings, &found)).unwrap_or_default();
    let mut with_flags = args.clone();
    with_flags.extend(flags.iter().map(String::as_str));
    let output = run_compiler(compiler_command(&meem, &with_flags)?, content.clone())?;
    let parsed = parse_json(&output, "Could not check");
    // مجمّع أقدم يرفض خياراً منها مع --check (خطأ استعمال، رمز 1، بلا JSON): فحص بلا الخيارات خير من لا فحص
    if parsed.is_err() && !flags.is_empty() && output.status.code() == Some(1) {
        let output = run_compiler(compiler_command(&meem, &args)?, content)?;
        return parse_json(&output, "Could not check");
    }
    parsed
}

/// خيارات التشغيل التي تُمرَّر إلى الفحص: ما سيُمرَّر عند التشغيل بالإعدادات الحالية (الخيارات بلا قيمة وحدها).
pub fn check_flags(settings: &Settings, found: &Discovered) -> Vec<String> {
    options::effective_flags(settings, &found.options)
        .into_iter()
        .filter(|flag| found.options.iter().any(|o| &o.flag == flag && !o.takes_value))
        .collect()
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
        return Err("Not a valid module name".into());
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

/// أكبر ملف من المكتبة القياسية يُعرض (كحد فتح ملفات المشروع).
const MAX_STANDARD_BYTES: u64 = 8 * 1024 * 1024;

/// ملف وحدة من المكتبة القياسية يُعرض للقراءة فقط (الانتقال إلى تعريف فيها). يُسأل المجمّع عن الوحدة باسمها من مجلد
/// مؤقت فارغ (فلا يحجبها ملف محلي ولا مكتبات/ المشروع)، ويُقرأ الملف الذي يصفه وحده، وبشرط أن يقول إنه قياسي:
/// لا يُقرأ بهذا الأمر مسار يمرّره الطلب.
#[tauri::command]
pub async fn standard_module_source(state: State<'_, AppState>, module: String) -> Result<Value, String> {
    if module.is_empty() || module.starts_with(['-', '.']) || module.contains(['/', '\\']) || module.chars().any(char::is_control) {
        return Err("Not a valid module name".into());
    }
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let empty = std::env::temp_dir().join(format!("mce-stdlib-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&empty).map_err(|e| format!("Could not create a temporary folder: {e}"))?;
    let result = (|| {
        let mut cmd = compiler_command(&state.compiler.wait()?, &["--list-module", module.as_str(), "--json"])?;
        cmd.current_dir(&empty);
        let output = run_compiler(cmd, None)?;
        parse_json(&output, "Could not describe the module")
    })();
    let _ = std::fs::remove_dir_all(&empty);
    let info = result?;
    let (file, content) = standard_source(&info)?;
    Ok(serde_json::json!({ "module": info.get("module").cloned().unwrap_or(Value::Null), "file": file, "content": content }))
}

/// مسار ملف الوحدة ومحتواه من وصف المجمّع، إن كانت قياسية وملفها مصدر ميم يُقرأ نصاً.
fn standard_source(info: &Value) -> Result<(String, String), String> {
    if info.get("standard").and_then(Value::as_bool) != Some(true) {
        return Err("Not a standard library module".into());
    }
    let file = info.get("file").and_then(Value::as_str).ok_or("The compiler did not name the module's file")?;
    let path = Path::new(file);
    if !file.ends_with(SOURCE_EXT) || !path.is_absolute() || !path.is_file() {
        return Err(format!("Not a valid module file: {file}"));
    }
    if std::fs::metadata(path).map(|m| m.len() > MAX_STANDARD_BYTES).unwrap_or(true) {
        return Err(format!("The module file is too large to show: {file}"));
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read {file}: {e}"))?;
    let content = String::from_utf8(bytes).map_err(|_| format!("{file} is not UTF-8"))?;
    Ok((file.to_string(), content))
}

/// الوحدات التي يجدها «استورد اسم» من الملف `name` (--list-modules --json): القياسية، وما بجواره، ومكتبات/، و MEEM_PATH.
#[tauri::command]
pub async fn available_modules(state: State<'_, AppState>, name: String) -> Result<Value, String> {
    validate_name(&name)?;
    let settings = state.settings.lock().unwrap().clone();
    let path = settings.project_path()?.join(&name).to_string_lossy().to_string();
    let output = run_compiler(compiler_command(&state.compiler.wait()?, &["--list-modules", path.as_str(), "--json"])?, None)?;
    parse_json(&output, "Could not list the modules")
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
            std::fs::create_dir_all(dir).map_err(|e| format!("Could not prepare the copy to fix: {e}"))?;
        }
        std::fs::write(&target, buffer.content.as_bytes()).map_err(|e| format!("Could not prepare the copy to fix: {e}"))?;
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
            fixed = Some(std::fs::read_to_string(&path).map_err(|e| format!("The fixed output is not valid text: {e}"))?);
        }
    }
    Ok(FixResult { fixed, report, code: output.status.code() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_command_reports_the_error_line_from_either_stream() {
        use std::process::{ExitStatus, Output};
        let output = |stdout: &str, stderr: &str| Output {
            status: ExitStatus::default(),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        };
        // خطأ استعمال على stderr (0.5.2) أو على stdout (قبله): الرسالة سطر الخطأ، لا سطر «للمساعدة»
        let usage = "error: an unknown option: --bogus\nfor help:  meem --help\n";
        for out in [output("", usage), output(usage, "")] {
            assert_eq!(parse_json(&out, "Could not check").unwrap_err(), "Could not check: error: an unknown option: --bogus");
        }
        // ملف ليس UTF-8: سطر الخطأ لا سطر التلميح
        let file = "\n[file error] line 1 - the file x.me is not UTF-8 (an invalid byte 0xff at position 10)\n  hint: save the file as UTF-8\n";
        assert!(parse_json(&output("", file), "Could not build").unwrap_err().starts_with("Could not build: [file error] line 1"));
        // نص بلا سطر خطأ: آخر سطر؛ ولا شيء: رسالة ثابتة
        assert_eq!(parse_json(&output("أول\n", "أخير\n"), "س").unwrap_err(), "س: أخير");
        assert_eq!(parse_json(&output("", ""), "س").unwrap_err(), "س: the compiler returned no result");
        // JSON على stdout يُقبل ولو طُبع تحذير على stderr
        assert_eq!(parse_json(&output("{\"ok\": true}", "تحذير\n"), "س").unwrap()["ok"], true);
    }

    #[test]
    fn only_a_standard_module_file_described_by_the_compiler_is_read() {
        let dir = std::env::temp_dir().join(format!("mce-stdlib-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("وحدة_تجربة.me");
        std::fs::write(&file, "داله جذر(س كسر) كسر:\n    ارجع س\n").unwrap();
        let path = file.to_string_lossy().to_string();
        let info = |standard: bool, file: &str| serde_json::json!({ "module": "وحدة_تجربة", "file": file, "standard": standard });
        let (got, content) = standard_source(&info(true, &path)).unwrap();
        assert_eq!(got, path);
        assert!(content.starts_with("داله جذر"));
        // وحدة من المشروع أو مكتبة أخرى: لا تُقرأ بهذا الأمر
        assert!(standard_source(&info(false, &path)).is_err());
        // ليس ملف ميم، أو مسار نسبي، أو غير موجود
        std::fs::write(dir.join("سر.txt"), "x").unwrap();
        assert!(standard_source(&info(true, &dir.join("سر.txt").to_string_lossy())).is_err());
        assert!(standard_source(&info(true, "وحدة_تجربة.me")).is_err());
        assert!(standard_source(&info(true, &dir.join("غائب.me").to_string_lossy())).is_err());
        // ليس UTF-8
        std::fs::write(dir.join("ثنائي.me"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(standard_source(&info(true, &dir.join("ثنائي.me").to_string_lossy())).unwrap_err().contains("UTF-8"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsaved_buffers_become_overlay_arguments_outside_the_project() {
        let project = std::env::temp_dir().join(format!("mce-project-{}", std::process::id()));
        let buffers = vec![
            Buffer { name: "مكتبه.me".into(), content: "محتوى غير محفوظ".into() },
            Buffer { name: "ادوات/قياس.me".into(), content: "آخر".into() },
        ];
        let overlay = overlays(&project, &buffers).unwrap();
        assert_eq!(overlay.args.len(), 4);
        assert_eq!(overlay.args[0], "--overlay");
        let (target, file) = overlay.args[1].split_once('=').unwrap();
        assert_eq!(Path::new(target), project.join("مكتبه.me"));
        assert_eq!(std::fs::read_to_string(file).unwrap(), "محتوى غير محفوظ");
        assert!(!Path::new(file).starts_with(&project), "الملف المؤقت خارج المشروع");
        assert!(overlay.args[3].starts_with(&format!("{}=", project.join("ادوات/قياس.me").display())));
        // لا شيء كُتب في المشروع، والمؤقت يُحذف مع زوال القيمة
        assert!(!project.exists());
        let file = file.to_string();
        drop(overlay);
        assert!(!Path::new(&file).exists());
        assert!(overlays(&project, &[]).unwrap().args.is_empty());
        assert!(overlays(&project, &[Buffer { name: "../خارج.me".into(), content: String::new() }]).is_err());
    }

    /// مجمّع زائف: يجيب عن --list-keywords بالميزات المعطاة، وعن --list-options و--help بما يُعطى، ويسجّل ما طُلب منه.
    #[cfg(unix)]
    fn fake_compiler(tag: &str, features: &str, listing: &str) -> (Meem, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("mce-options-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("listing.json"), listing).unwrap();
        let help = "Run options:\n  --strict   من المساعدة\n  --debug-mem   ذاكرة\nBuild options:\n  -O   تحسين\n  --static   ساكن\n";
        std::fs::write(dir.join("help.txt"), help).unwrap();
        let body = format!(
            "#!/bin/sh\nhere=\"$(dirname \"$0\")\"\necho \"$1\" >> \"$here/calls.log\"\ncase \"$1\" in\n  --list-keywords) echo '{{\"features\": [{features}]}}' ;;\n  --list-options) cat \"$here/listing.json\" ;;\n  --help) cat \"$here/help.txt\" ;;\nesac\n"
        );
        let program = dir.join("meem");
        std::fs::write(&program, body).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        (Meem { program: program.to_string_lossy().to_string(), source: "custom", dir: dir.clone() }, dir)
    }

    #[cfg(unix)]
    #[test]
    fn options_come_from_list_options_when_declared_and_from_help_otherwise() {
        let listing = r#"{"version": 1, "contract": 1, "options": [
            {"name": "--strict", "takes_value": false, "value_optional": false, "scope": "run", "description": "من القائمة"},
            {"name": "--new-run", "takes_value": false, "value_optional": false, "scope": "run", "description": "جديد"},
            {"name": "-O", "takes_value": false, "value_optional": false, "scope": "build", "description": "تحسين أقوى"},
            {"name": "--static", "takes_value": false, "value_optional": false, "scope": "build", "description": "ساكن"}]}"#;
        let flags = |found: &Discovered| found.options.iter().map(|o| format!("{}:{}", o.scope, o.flag)).collect::<Vec<_>>();
        let calls = |dir: &Path| std::fs::read_to_string(dir.join("calls.log")).unwrap().lines().map(str::to_string).collect::<Vec<_>>();

        // 1) المجمّع يعلن list-options: الخيارات من JSON، ولا يُطلب نص المساعدة
        let (meem, dir) = fake_compiler("json", r#""build", "build-opt", "list-options""#, listing);
        let found = discover_fresh(&meem).unwrap();
        assert_eq!(found.source, "list-options");
        assert_eq!(flags(&found), ["run:--strict", "run:--new-run", "build:-O", "build:--static"]);
        assert_eq!(found.options[0].description, "من القائمة");
        assert!(found.has("build-opt"));
        assert_eq!(calls(&dir), ["--list-keywords", "--list-options"]);
        let _ = std::fs::remove_dir_all(dir);

        // 2) لا يعلن الميزة: محلل نص المساعدة، ولا يُطلب --list-options (والمحلل لا يرى -O)
        let (meem, dir) = fake_compiler("help", r#""build""#, listing);
        let found = discover_fresh(&meem).unwrap();
        assert_eq!(found.source, "help");
        assert_eq!(flags(&found), ["run:--strict", "run:--debug-mem", "build:--static"]);
        assert_eq!(found.options[0].description, "من المساعدة");
        assert!(!found.has("build-opt") && !found.has("list-options"));
        assert_eq!(calls(&dir), ["--list-keywords", "--help"]);
        let _ = std::fs::remove_dir_all(dir);

        // 3) يعلن الميزة وخرجه ليس بالشكل المعلن: رجوع إلى نص المساعدة
        let (meem, dir) = fake_compiler("broken", r#""list-options""#, "ليس JSON");
        let found = discover_fresh(&meem).unwrap();
        assert_eq!(found.source, "help");
        assert_eq!(flags(&found), ["run:--strict", "run:--debug-mem", "build:--static"]);
        assert_eq!(calls(&dir), ["--list-keywords", "--list-options", "--help"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_check_gets_the_run_options_that_are_on() {
        let listing: Value = serde_json::from_str(r#"{"options": [
            {"name": "--strict", "takes_value": false, "scope": "run", "description": ""},
            {"name": "--no-unsafe", "takes_value": false, "scope": "run", "description": ""},
            {"name": "--debug-mem", "takes_value": false, "scope": "run", "description": ""},
            {"name": "--static", "takes_value": false, "scope": "build", "description": ""}]}"#).unwrap();
        let found = Discovered { options: options::options_from_json(&listing).unwrap(), features: vec![], source: "list-options" };
        let mut settings = Settings::default();
        // التطوير: خيار الكشف مفعّل افتراضياً؛ وما فعّله المستخدم؛ ولا خيار بناء ولا خيار لا يعلنه المجمّع
        settings.run_flags.insert("--no-unsafe".into(), true);
        settings.run_flags.insert("--static".into(), true);
        settings.run_flags.insert("--no-system".into(), true);
        assert_eq!(check_flags(&settings, &found), ["--no-unsafe", "--debug-mem"]);
        settings.run_profile = "final".into();
        settings.run_flags.insert("--strict".into(), true);
        assert_eq!(check_flags(&settings, &found), ["--strict", "--no-unsafe"]);
    }

    #[test]
    fn build_arguments_and_output_stay_inside_the_project() {
        let options = options::parse_options("Run options:\n  --strict   خطأ\n  --debug-mem   ذاكرة\nBuild options:\n  --static   ساكن\n  --target هدف   هدف\n");
        let supported = Discovered { options, features: vec!["build".into()], source: "help" };
        let mut settings = Settings::default();
        let args = |output: Option<&Path>, flags: &[&str], settings: &Settings| {
            build_args("ادوات/س.me", output, &flags.iter().map(|f| f.to_string()).collect::<Vec<_>>(), settings, &supported)
        };
        assert_eq!(args(None, &[], &settings).unwrap(), ["build", "ادوات/س.me", "--json"]);
        settings.run_flags.insert("--strict".into(), true);
        settings.run_flags.insert("--debug-mem".into(), true);
        // خيارات التطوير لا تدخل ملفاً تنفيذياً، وخيار البناء يُقبل إن أعلنه المجمّع بلا قيمة
        assert_eq!(
            args(Some(Path::new("/مشروع/ناتج")), &["--static"], &settings).unwrap(),
            ["build", "ادوات/س.me", "-o", "/مشروع/ناتج", "--static", "--strict", "--json"]
        );
        assert!(args(None, &["--target"], &settings).is_err(), "خيار يأخذ قيمة");
        assert!(args(None, &["--strict"], &settings).is_err(), "خيار تشغيل ليس خيار بناء");
        assert!(args(None, &["-o"], &settings).is_err());
        // «محسّن»: يُرفض ما لم يعلن المجمّع الميزة build-opt، ويُمرَّر -O حين يعلنها
        assert!(args(None, &["-O"], &settings).unwrap_err().contains("-O"));
        let optimizing = Discovered { features: vec!["build".into(), "build-opt".into()], ..supported.clone() };
        assert_eq!(
            build_args("س.me", None, &["-O".to_string(), "--static".to_string()], &settings, &optimizing).unwrap(),
            ["build", "س.me", "-O", "--static", "--strict", "--json"]
        );
        // 0.6.0: ‎-O0‎ مع build-o0 وحدها؛ و‎--cpu=native‎ من الإعدادات إن أعلنه المجمّع، ولا يُقبل في flags
        assert!(build_args("س.me", None, &["-O0".to_string()], &settings, &optimizing).unwrap_err().contains("-O0"));
        let mut listed = supported.options.clone();
        listed.push(CompilerOption { flag: "--cpu=native".into(), description: String::new(), dev_only: false, default_on: false, scope: "build", takes_value: false });
        let current = Discovered { options: listed, features: vec!["build".into(), "build-o0".into(), "cpu-native".into()], source: "list-options" };
        assert_eq!(build_args("س.me", None, &["-O0".to_string()], &settings, &current).unwrap(), ["build", "س.me", "-O0", "--strict", "--json"]);
        assert!(build_args("س.me", None, &["--cpu=native".to_string()], &settings, &current).is_err());
        let mut native = settings.clone();
        native.run_flags.insert("--cpu=native".into(), true);
        assert_eq!(build_args("س.me", None, &[], &native, &current).unwrap(), ["build", "س.me", "--cpu=native", "--strict", "--json"]);
        // المجمّع لا يعلن cpu-native: لا يُمرَّر ولو بقي مفعّلاً في إعدادات قديمة
        assert_eq!(build_args("س.me", None, &[], &native, &optimizing).unwrap(), ["build", "س.me", "--strict", "--json"]);
        // ولا يدخل التشغيل أبداً (خيار بناء)
        assert!(!options::effective_flags(&native, &current.options).contains(&"--cpu=native".to_string()));

        let dir = std::env::temp_dir().join(format!("mce-build-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("ادوات")).unwrap();
        let ok = build_output(&dir, "س.me", "ادوات/برنامج").unwrap();
        assert!(ok.ends_with("ادوات/برنامج") && ok.starts_with(dir.canonicalize().unwrap()));
        for bad in ["", "  ", "../خارج", "/tmp/خارج", "س.me", "ادوات/آخر.me", "ادوات", "غائب/برنامج", "-o", "ا:ب"] {
            assert!(build_output(&dir, "س.me", bad).is_err(), "{bad:?}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }
}
