//! المجمّع الذي يستعمله المحرر: النسخة المضمَّنة في حزمة المحرر (الافتراضي)، أو «مجمّع مخصص» من الإعدادات
//! (للتطوير). لا بحث في PATH ولا في مجلدات المشروع. عند البدء وعند تغيير الإعداد يُفحص في الخلفية:
//! `meem --version --json` (رقم العقد والإصدار) ثم `meem --self-test`؛ والأوامر التي تحتاج المجمّع تنتظر
//! النتيجة على خيوطها هي، فلا تتأخر الواجهة.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::settings::Settings;
use crate::AppState;

/// رقم عقد الأدوات (docs/tools-contract.md في المجمّع) الذي بُني عليه هذا المحرر.
pub const SUPPORTED_CONTRACT: u64 = 1;
/// إصدار الحزمة المضمَّنة وعقدها كما ثُبّتا في src-tauri/meem-bundle.json (يقرؤه build.rs).
pub const PINNED_VERSION: &str = env!("MEEM_PIN_VERSION");
const PINNED_CONTRACT: &str = env!("MEEM_PIN_CONTRACT");

const fn parse_u64(text: &str) -> u64 {
    let bytes = text.as_bytes();
    let mut value = 0u64;
    let mut i = 0;
    while i < bytes.len() {
        assert!(bytes[i].is_ascii_digit(), "meem-bundle.json: contract ليس رقماً");
        value = value * 10 + (bytes[i] - b'0') as u64;
        i += 1;
    }
    value
}
// البناء يُرفض إن ثُبّتت حزمة بعقد غير الذي كُتب له المحرر
const _: () = assert!(
    parse_u64(PINNED_CONTRACT) == SUPPORTED_CONTRACT,
    "meem-bundle.json: عقد الحزمة المثبَّتة يخالف SUPPORTED_CONTRACT في compiler.rs"
);

pub fn exe_name() -> &'static str {
    if cfg!(windows) { "meem.exe" } else { "meem" }
}

/// مجلد الحزمة المضمَّنة: موارد التطبيق (بجوار المنفِّذ المثبَّت). في نسخة التطوير وحدها يسبقه المتغير
/// MEEM_BUNDLE (مسار مجلد الحزمة)، فلا تُنسخ الحزمة إلى شجرة المصدر.
pub fn bundled_dir(app: &AppHandle) -> Option<PathBuf> {
    if cfg!(debug_assertions) {
        if let Ok(dir) = std::env::var("MEEM_BUNDLE") {
            if !dir.trim().is_empty() {
                return Some(PathBuf::from(dir));
            }
        }
    }
    app.path().resource_dir().ok().map(|dir| dir.join("meem"))
}

/// المنفِّذ meem ومن أين هو: "bundled" (المضمَّن) أو "custom" (مجمّع مخصص من الإعدادات)، ومجلده.
#[derive(Clone, Debug, PartialEq)]
pub struct Meem {
    pub program: String,
    pub source: &'static str,
    pub dir: PathBuf,
}

/// المجمّع المخصص إن حُدّد في الإعدادات، وإلا المضمَّن. لا رجوع صامت من أحدهما إلى الآخر ولا إلى PATH.
pub fn resolve(settings: &Settings, bundled: Option<&Path>) -> Result<Meem, String> {
    if let Some(custom) = settings.meem_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let path = Path::new(custom);
        return if path.is_file() {
            Ok(Meem { program: custom.to_string(), source: "custom", dir: path.parent().unwrap_or(Path::new(".")).to_path_buf() })
        } else {
            Err(format!(
                "المجمّع المخصص في الإعدادات لا يشير إلى ملف: {custom}\nصحّحه في الإعدادات (⚙) أو أفرغه ليُستعمل المجمّع المضمَّن."
            ))
        };
    }
    let Some(dir) = bundled else {
        return Err("تثبيت المحرر تالف: تعذّر تحديد مجلد موارد التطبيق الذي فيه المجمّع المضمَّن. أعد تثبيت المحرر.".into());
    };
    let program = dir.join(exe_name());
    if program.is_file() {
        Ok(Meem { program: program.to_string_lossy().to_string(), source: "bundled", dir: dir.to_path_buf() })
    } else {
        Err(format!(
            "تثبيت المحرر تالف: المجمّع المضمَّن غير موجود في\n  {}\nأعد تثبيت المحرر. (للتطوير: حدّد «مجمّعاً مخصصاً» في الإعدادات ⚙.)",
            program.display()
        ))
    }
}

#[derive(Serialize, Default, Debug, Clone)]
pub struct EnvInfo {
    /// الفحص ما زال جارياً في الخلفية (بقية الحقول لم تُملأ بعد).
    pub checking: bool,
    /// مسار المنفِّذ meem ومجلده، ومن أين أُخذ: "bundled" أو "custom".
    pub meem: String,
    pub dir: String,
    pub source: String,
    pub version: String,
    /// إصدار الحزمة التي بُني عليها المحرر.
    pub pinned_version: String,
    /// رقم عقد الأدوات عند المجمّع، وما يدعمه المحرر.
    pub contract: Option<u64>,
    pub supported_contract: u64,
    pub python: String,
    pub llvmlite: String,
    /// سطر نجاح الفحص الذاتي (meem --self-test).
    pub self_test: String,
    /// المجمّع موجود، عقده يوافق المحرر، وفحصه الذاتي نجح.
    pub ok: bool,
    /// المجمّع غير موجود أصلاً.
    pub missing: bool,
    pub error: Option<String>,
}

/// يقرأ خرج `meem --version --json` ويقارن رقم العقد بما يدعمه المحرر. ok = العقد موافق.
pub fn read_version(json: &str, info: &mut EnvInfo) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json) else {
        info.error = Some(
            "المجمّع لا يفهم «meem --version --json»: نسخة أقدم من عقد الأدوات الذي يحتاجه المحرر. حدّث المجمّع.".into(),
        );
        return;
    };
    let text = |key: &str| value.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
    info.version = text("version");
    info.python = text("python");
    info.llvmlite = text("llvmlite");
    info.contract = value.get("contract").and_then(|v| v.as_u64());
    match info.contract {
        Some(c) if c == SUPPORTED_CONTRACT => info.ok = true,
        Some(c) if c > SUPPORTED_CONTRACT => {
            info.error = Some(format!(
                "المجمّع (meem {}) عقد أدواته {c}، والمحرر يدعم العقد {SUPPORTED_CONTRACT}: المجمّع أحدث من المحرر. \
حدّث المحرر، أو استعمل مجمّعاً بالعقد {SUPPORTED_CONTRACT}.",
                info.version
            ));
        }
        Some(c) => {
            info.error = Some(format!(
                "المجمّع (meem {}) عقد أدواته {c}، والمحرر يحتاج العقد {SUPPORTED_CONTRACT}: المجمّع أقدم من المحرر. حدّث المجمّع.",
                info.version
            ));
        }
        None => info.error = Some("خرج «meem --version --json» بلا رقم عقد (contract). حدّث المجمّع.".into()),
    }
}

fn quiet(program: &str, args: &[&str]) -> Command {
    let mut cmd = Command::new(program);
    cmd.args(args).env("PYTHONUTF8", "1").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

/// يشغّل أمراً قصيراً بمهلة ويرجع (نجح؟، خرجه). الأمر الذي لا ينتهي يُقتل.
fn run_with_timeout(mut cmd: Command, limit: Duration) -> Result<(bool, String), String> {
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => break,
            None if started.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("لم ينتهِ خلال {} ثانية", limit.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(15)),
        }
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    Ok((out.status.success(), text))
}

/// الفحص كله (يُجرى في خيط خلفي): وجود المنفِّذ، إصداره وعقده، ثم الفحص الذاتي.
pub fn inspect(settings: &Settings, bundled: Option<&Path>) -> (Option<Meem>, EnvInfo) {
    let mut info = EnvInfo { supported_contract: SUPPORTED_CONTRACT, pinned_version: PINNED_VERSION.into(), ..Default::default() };
    let meem = match resolve(settings, bundled) {
        Ok(m) => m,
        Err(e) => {
            info.missing = true;
            info.source = if settings.meem_path.is_some() { "custom" } else { "bundled" }.into();
            info.error = Some(e);
            return (None, info);
        }
    };
    info.meem = meem.program.clone();
    info.dir = meem.dir.to_string_lossy().to_string();
    info.source = meem.source.into();
    let what = if meem.source == "bundled" { "المجمّع المضمَّن" } else { "المجمّع المخصص" };
    let damaged = if meem.source == "bundled" { "تثبيت المحرر تالف: " } else { "" };
    let last = |text: &str| text.trim().lines().last().unwrap_or("بلا رسالة").trim().to_string();
    match run_with_timeout(quiet(&meem.program, &["--version", "--json"]), Duration::from_secs(60)) {
        Ok((true, text)) => read_version(&text, &mut info),
        Ok((false, text)) => info.error = Some(format!("{damaged}تعذّر تشغيل {what} («{} --version --json»): {}", meem.program, last(&text))),
        Err(e) => info.error = Some(format!("{damaged}تعذّر تشغيل {what} («{}»): {e}", meem.program)),
    }
    if !info.ok {
        return (Some(meem), info);
    }
    if meem.source == "bundled" && info.version != PINNED_VERSION {
        info.ok = false;
        info.error = Some(format!(
            "تثبيت المحرر تالف: المجمّع المضمَّن بالإصدار {} والمحرر بُني مع الإصدار {PINNED_VERSION}. أعد تثبيت المحرر.",
            info.version
        ));
        return (Some(meem), info);
    }
    match run_with_timeout(quiet(&meem.program, &["--self-test"]), Duration::from_secs(120)) {
        Ok((true, text)) => info.self_test = last(&text),
        Ok((false, text)) => {
            info.ok = false;
            info.error = Some(format!("{damaged}فشل الفحص الذاتي لـ{what} (meem --self-test):\n{}", text.trim()));
        }
        Err(e) => {
            info.ok = false;
            info.error = Some(format!("{damaged}الفحص الذاتي لـ{what} (meem --self-test): {e}"));
        }
    }
    (Some(meem), info)
}

/// حالة المجمّع المشتركة: نتيجة آخر فحص، أو «يُفحص الآن».
#[derive(Default)]
pub struct Compiler {
    slot: Mutex<Slot>,
    changed: Condvar,
}

#[derive(Default)]
struct Slot {
    generation: u64,
    result: Option<(Option<Meem>, EnvInfo)>,
}

impl Compiler {
    /// يبدأ فحصاً جديداً في الخلفية (عند الإقلاع وعند تغيير المجمّع المخصص) ويعود فوراً.
    pub fn start_check(app: &AppHandle) {
        let state = app.state::<AppState>();
        let generation = {
            let mut slot = state.compiler.slot.lock().unwrap();
            slot.generation += 1;
            slot.result = None;
            slot.generation
        };
        let settings = state.settings.lock().unwrap().clone();
        let bundled = bundled_dir(app);
        let _ = app.emit("compiler-status", state.compiler.info());
        let app = app.clone();
        std::thread::spawn(move || {
            let result = inspect(&settings, bundled.as_deref());
            let state = app.state::<AppState>();
            {
                let mut slot = state.compiler.slot.lock().unwrap();
                if slot.generation != generation {
                    return; // بدأ فحص أحدث
                }
                slot.result = Some(result);
            }
            state.compiler.changed.notify_all();
            let _ = app.emit("compiler-status", state.compiler.info());
        });
    }

    /// الحالة الآن دون انتظار.
    pub fn info(&self) -> EnvInfo {
        match &self.slot.lock().unwrap().result {
            Some((_, info)) => info.clone(),
            None => EnvInfo { checking: true, supported_contract: SUPPORTED_CONTRACT, pinned_version: PINNED_VERSION.into(), ..Default::default() },
        }
    }

    /// المجمّع السليم، بعد انتظار انتهاء الفحص الجاري (على خيط المستدعي). خطأ الفحص يرجع كما هو.
    pub fn wait(&self) -> Result<Meem, String> {
        let deadline = Instant::now() + Duration::from_secs(200);
        let mut slot = self.slot.lock().unwrap();
        loop {
            if let Some((meem, info)) = &slot.result {
                return match (meem, info.ok) {
                    (Some(meem), true) => Ok(meem.clone()),
                    _ => Err(info.error.clone().unwrap_or_else(|| "المجمّع غير متاح".into())),
                };
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("فحص المجمّع لم ينتهِ".into());
            }
            slot = self.changed.wait_timeout(slot, left).unwrap().0;
        }
    }
}

/// حالة المجمّع لشريط الحالة: «يُفحص» أو نتيجة الفحص. لا ينتظر.
#[tauri::command]
pub fn env_info(state: State<AppState>) -> EnvInfo {
    state.compiler.info()
}

/// يعيد الفحص (زر «أعد المحاولة»).
#[tauri::command]
pub fn recheck_compiler(app: AppHandle) {
    Compiler::start_check(&app);
}

#[derive(Serialize)]
pub struct About {
    pub editor_version: String,
    pub compiler: EnvInfo,
    /// محتوى bundle-info.json من مجلد المجمّع (الإصدار، الإيداع، المنصة، تاريخ البناء) إن وُجد.
    pub bundle: Option<serde_json::Value>,
    /// نص ملف NOTICE الذي تسلّمه حزمة المجمّع، وأسماء ملفات الرخص بجواره (licenses/).
    pub notice: Option<String>,
    pub licenses: Vec<String>,
}

fn compiler_dir(state: &State<AppState>) -> Option<PathBuf> {
    let info = state.compiler.info();
    (!info.dir.is_empty()).then(|| PathBuf::from(info.dir))
}

/// ما تعرضه نافذة «حول»: إصدار المحرر، المجمّع المستعمل الآن، ورخص المكوّنات المضمَّنة معه.
#[tauri::command(async)]
pub fn about_info(app: AppHandle, state: State<AppState>) -> About {
    let dir = compiler_dir(&state);
    let read = |name: &str| dir.as_ref().and_then(|d| std::fs::read_to_string(d.join(name)).ok());
    let mut licenses: Vec<String> = dir
        .as_ref()
        .and_then(|d| std::fs::read_dir(d.join("licenses")).ok())
        .map(|entries| entries.flatten().filter(|e| e.path().is_file()).filter_map(|e| e.file_name().into_string().ok()).collect())
        .unwrap_or_default();
    licenses.sort();
    About {
        editor_version: app.package_info().version.to_string(),
        compiler: state.compiler.info(),
        bundle: read("bundle-info.json").and_then(|text| serde_json::from_str(&text).ok()),
        notice: read("NOTICE"),
        licenses,
    }
}

/// نص رخصة واحدة من مجلد licenses/ بجوار المجمّع.
#[tauri::command(async)]
pub fn about_license(state: State<AppState>, name: String) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err("اسم ملف رخصة غير صالح".into());
    }
    let dir = compiler_dir(&state).ok_or("لا مجمّع")?;
    let path = dir.join("licenses").join(&name);
    if std::fs::metadata(&path).map(|m| m.len() > 4 * 1024 * 1024).unwrap_or(true) {
        return Err(format!("تعذّرت قراءة الرخصة '{name}'"));
    }
    std::fs::read(&path).map(|bytes| String::from_utf8_lossy(&bytes).to_string()).map_err(|e| format!("تعذّرت قراءة الرخصة '{name}': {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-compiler-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    fn script(dir: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(exe_name());
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn bundled_by_default_custom_overrides_and_path_is_never_searched() {
        let (bundle, custom_dir, on_path) = (temp("bundle"), temp("custom"), temp("path"));
        fs::write(bundle.join(exe_name()), "").unwrap();
        fs::write(on_path.join(exe_name()), "").unwrap();
        // المضمَّن هو الافتراضي
        let found = resolve(&Settings::default(), Some(&bundle)).unwrap();
        assert_eq!((found.source, found.dir.as_path()), ("bundled", bundle.as_path()));
        // المخصص يستبدله
        let custom = custom_dir.join("meem-خاص");
        fs::write(&custom, "").unwrap();
        let settings = Settings { meem_path: Some(custom.to_string_lossy().to_string()), ..Default::default() };
        let found = resolve(&settings, Some(&bundle)).unwrap();
        assert_eq!((found.source, found.dir.as_path()), ("custom", custom_dir.as_path()));
        // مخصص لا وجود له: خطأ واضح، لا رجوع صامت إلى المضمَّن
        let wrong = Settings { meem_path: Some("/لا/وجود/له/meem".into()), ..Default::default() };
        assert!(resolve(&wrong, Some(&bundle)).unwrap_err().contains("المجمّع المخصص"));
        // لا مضمَّن: «تثبيت تالف»، ولو كان meem في PATH أو في مجلد المشروع
        let old_path = std::env::var_os("PATH");
        std::env::set_var("PATH", &on_path);
        let project = Settings { project_dir: Some(on_path.to_string_lossy().to_string()), ..Default::default() };
        let error = resolve(&project, Some(&temp("empty"))).unwrap_err();
        if let Some(p) = old_path {
            std::env::set_var("PATH", p);
        }
        assert!(error.contains("تثبيت المحرر تالف") && error.contains("غير موجود"), "{error}");
        assert!(resolve(&Settings::default(), None).unwrap_err().contains("تثبيت المحرر تالف"));
    }

    #[test]
    fn compares_the_tools_contract() {
        let check = |json: &str| {
            let mut info = EnvInfo::default();
            read_version(json, &mut info);
            info
        };
        let same = check(&format!(r#"{{"name":"meem","version":"0.4.0","contract":{SUPPORTED_CONTRACT},"python":"3.13","llvmlite":"0.49"}}"#));
        assert!(same.ok && same.error.is_none());
        assert_eq!((same.version.as_str(), same.python.as_str(), same.llvmlite.as_str()), ("0.4.0", "3.13", "0.49"));
        let newer = check(&format!(r#"{{"version":"9.0.0","contract":{}}}"#, SUPPORTED_CONTRACT + 1));
        assert!(!newer.ok && newer.error.as_deref().unwrap().contains("أحدث من المحرر"));
        let older = check(r#"{"version":"0.1.0","contract":0}"#);
        assert!(!older.ok && older.error.as_deref().unwrap().contains("أقدم من المحرر"));
        assert!(check(r#"{"version":"0.4.0"}"#).error.unwrap().contains("contract"));
        assert!(check("meem 0.3.0").error.unwrap().contains("--version --json"));
        assert_eq!(parse_u64("12"), 12);
    }

    #[cfg(unix)]
    #[test]
    fn inspection_reports_damage_clearly() {
        let version = format!(r#"{{"name":"meem","version":"{PINNED_VERSION}","contract":{SUPPORTED_CONTRACT},"python":"3","llvmlite":"0"}}"#);
        // سليم: العقد موافق والفحص الذاتي نجح
        let good = temp("good");
        script(&good, &format!("case \"$1\" in --version) echo '{version}';; --self-test) echo 'meem: الفحص الذاتي نجح';; esac"));
        let (meem, info) = inspect(&Settings::default(), Some(&good));
        assert!(info.ok && info.error.is_none(), "{info:?}");
        assert_eq!((info.source.as_str(), info.self_test.as_str()), ("bundled", "meem: الفحص الذاتي نجح"));
        assert_eq!(meem.unwrap().dir, good);
        // الفحص الذاتي فشل: «تثبيت تالف» ومعه رسالة المجمّع
        let broken = temp("broken");
        script(&broken, &format!("case \"$1\" in --version) echo '{version}';; --self-test) echo 'تعذّر تحميل LLVM' >&2; exit 1;; esac"));
        let (_, info) = inspect(&Settings::default(), Some(&broken));
        let error = info.error.unwrap();
        assert!(!info.ok && error.contains("تثبيت المحرر تالف") && error.contains("الفحص الذاتي") && error.contains("تعذّر تحميل LLVM"), "{error}");
        // إصدار غير الذي بُني عليه المحرر
        let other = temp("other");
        script(&other, &format!("echo '{{\"version\":\"0.0.1\",\"contract\":{SUPPORTED_CONTRACT}}}'"));
        let (_, info) = inspect(&Settings::default(), Some(&other));
        assert!(!info.ok && info.error.unwrap().contains("بُني مع الإصدار"));
        // المنفِّذ لا يعمل أصلاً
        let dead = temp("dead");
        script(&dead, "echo 'خطأ في الإقلاع' >&2; exit 127");
        let (_, info) = inspect(&Settings::default(), Some(&dead));
        assert!(!info.ok && info.error.unwrap().contains("تعذّر تشغيل المجمّع المضمَّن"));
        // مجمّع مخصص بعقد أحدث: رسالة العقد، بلا «تثبيت تالف»، ولا يُقارن إصداره بالمثبَّت
        let custom = temp("custom");
        let path = script(&custom, "echo '{\"version\":\"9.9.9\",\"contract\":99}'");
        let settings = Settings { meem_path: Some(path.to_string_lossy().to_string()), ..Default::default() };
        let (_, info) = inspect(&settings, Some(&good));
        let error = info.error.unwrap();
        assert!(info.source == "custom" && error.contains("أحدث من المحرر") && !error.contains("تالف"), "{error}");
        // غياب المضمَّن
        let (meem, info) = inspect(&Settings::default(), Some(&temp("none")));
        assert!(meem.is_none() && info.missing && info.error.unwrap().contains("غير موجود"));
    }
}
