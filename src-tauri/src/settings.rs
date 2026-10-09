//! الإعدادات المحفوظة، والعثور على المجمّع (الأمر meem) والتحقق من توافق عقده مع المحرر.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;

/// رقم عقد الأدوات (docs/tools-contract.md في المجمّع) الذي بُني عليه هذا المحرر.
pub const SUPPORTED_CONTRACT: u64 = 1;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// المجلد الذي تُعرض ملفاته (.م) وتُفتح فيه الطرفية.
    pub project_dir: Option<String>,
    /// مسار الأمر meem؛ فارغ = يُبحث عنه في PATH.
    pub meem_path: Option<String>,
    /// اختيار المستخدم الصريح لكل خيار تشغيل يعلن عنه المجمّع (--strict ...)؛ ما لم يُذكر يأخذ افتراضه.
    pub run_flags: BTreeMap<String, bool>,
    /// وسائط إضافية حرة تُلحق بأمر التشغيل كما هي.
    pub extra_args: String,
    /// صدفة الطرفية؛ فارغ = $SHELL.
    pub shell: Option<String>,
    /// خط الطرفية (سلسلة خطوط CSS)؛ فارغ = السلسلة الافتراضية. وحجمه بالبكسل؛ 0 = الافتراضي.
    pub terminal_font: Option<String>,
    pub terminal_font_size: u32,
    /// ارتفاع لوحة الطرفية بالبكسل (0 = الافتراضي)، وهل هي مخفية؛ يُحفظان بين الجلسات.
    pub terminal_height: u32,
    pub terminal_hidden: bool,
    /// جهة واجهة اللوحة (التبويبات والأزرار): "rtl" من اليمين (الافتراضي) أو "ltr".
    pub terminal_side: String,
    /// وضع التشغيل: "dev" (تطوير، الافتراضي) أو "final" (نهائي: بلا خيارات التطوير).
    pub run_profile: String,
    /// حالة كل مشروع فُتح (مفتاحها مسار مجلده): ملفه الرئيسي وحالة شجرة ملفاته.
    pub projects: BTreeMap<String, ProjectState>,
}

/// ما يُحفظ لكل مشروع. يُحفظ في إعدادات المحرر لا في مجلد المشروع، فلا يُضاف إليه ملف.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectState {
    /// الملف الرئيسي للبرنامج (نسبي للمشروع): ما يشغّله زر التشغيل ولو كان المعروض ملفاً آخر.
    pub main_file: Option<String>,
    /// المجلدات المفتوحة في شجرة الملفات، وهل تُعرض الملفات المخفية.
    pub expanded: Vec<String>,
    pub show_hidden: bool,
}

/// يحفظ حالة المشروع الحالي وحدها (لا يمسّ بقية الإعدادات).
#[tauri::command]
pub fn set_project_state(app: AppHandle, state: State<AppState>, project: ProjectState) -> Result<Settings, String> {
    let mut settings = state.settings.lock().unwrap().clone();
    let dir = settings.project_dir.clone().ok_or("لم يُفتح مجلد مشروع بعد")?;
    let mut clean = project;
    clean.main_file = clean.main_file.filter(|f| crate::files::validate_name(f).is_ok());
    clean.expanded.retain(|d| !d.is_empty() && crate::tree::check_relative(d).is_ok());
    clean.expanded.truncate(2000);
    settings.projects.insert(dir, clean);
    persist(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    // MCE_CONFIG_DIR يعزل إعدادات الاختبارات الآلية عن إعدادات المستخدم
    let dir = match std::env::var("MCE_CONFIG_DIR") {
        Ok(d) if !d.is_empty() => PathBuf::from(d),
        _ => app.path().app_config_dir().ok()?,
    };
    Some(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Settings {
    settings_path(app)
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn persist(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app).ok_or("تعذّر تحديد مجلد الإعدادات")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("تعذّر إنشاء مجلد الإعدادات: {e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| format!("تعذّر حفظ الإعدادات: {e}"))
}

#[tauri::command]
pub fn get_settings(state: State<AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
pub fn set_settings(app: AppHandle, state: State<AppState>, settings: Settings) -> Result<Settings, String> {
    let mut clean = settings;
    clean.meem_path = clean.meem_path.filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string());
    clean.shell = clean.shell.filter(|s| !s.trim().is_empty());
    clean.terminal_font = clean.terminal_font.filter(|s| !s.trim().is_empty());
    clean.extra_args = clean.extra_args.trim().to_string();
    crate::options::extra_args(&clean)?;      // وسائط حرة غير صالحة تُرفض عند الحفظ لا عند التشغيل
    if clean.terminal_side != "ltr" {
        clean.terminal_side = "rtl".into();
    }
    if clean.run_profile != "final" {
        clean.run_profile = "dev".into();
    }
    persist(&app, &clean)?;
    *state.settings.lock().unwrap() = clean.clone();
    Ok(clean)
}

/// يفتح مربع اختيار مجلد النظام. (أمر غير متزامن كي لا يُحجز الخيط الرئيسي.)
#[tauri::command]
pub async fn pick_project_dir(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().set_title("اختر مجلد المشروع").blocking_pick_folder();
    match picked {
        None => Ok(None),
        Some(p) => {
            let path = p.into_path().map_err(|e| format!("مسار غير صالح: {e}"))?;
            Ok(Some(path.to_string_lossy().to_string()))
        }
    }
}

/// يجعل المجلد مشروعاً حالياً ويحفظه في الإعدادات.
#[tauri::command]
pub fn open_project(app: AppHandle, state: State<AppState>, dir: String) -> Result<Settings, String> {
    if !Path::new(&dir).is_dir() {
        return Err(format!("المجلد غير موجود: {dir}"));
    }
    let mut settings = state.settings.lock().unwrap().clone();
    settings.project_dir = Some(dir);
    persist(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

impl Settings {
    pub fn project_path(&self) -> Result<PathBuf, String> {
        let dir = self.project_dir.as_deref().ok_or("لم يُفتح مجلد مشروع بعد")?;
        let path = PathBuf::from(dir);
        if path.is_dir() {
            Ok(path)
        } else {
            Err(format!("مجلد المشروع غير موجود: {dir}"))
        }
    }
}

/// خطوات التثبيت التي تُعرض حين لا يوجد المجمّع (من docs/cli.md في المجمّع).
pub const INSTALL_STEPS: &str = "لم يُعثر على مجمّع ميم (الأمر meem).\n\
ثبّته من مجلد المجمّع:\n\
  python3 -m pip install llvmlite\n\
  python3 install.py          (يضع الأمر meem في ‎~/.local/bin‎)\n\
ثم تأكد أن مجلد الأمر في PATH (المثبّت يطبع السطر الذي تضيفه)، أو اكتب مسار meem في الإعدادات (⚙).";

/// أسماء ملف الأمر على هذا النظام.
fn executable_names() -> &'static [&'static str] {
    if cfg!(windows) { &["meem.cmd", "meem.exe", "meem.bat"] } else { &["meem"] }
}

/// يبحث عن meem في مجلدات PATH المعطاة (بلا تشغيل شيء).
pub fn find_in_path(path_var: &str) -> Option<PathBuf> {
    std::env::split_paths(path_var)
        .filter(|dir| !dir.as_os_str().is_empty())
        .flat_map(|dir| executable_names().iter().map(move |name| dir.join(name)))
        .find(|candidate| candidate.is_file())
}

/// الأمر meem وسبب اختياره: "settings" (من الإعدادات) أو "path" (من PATH).
#[derive(Debug, PartialEq)]
pub struct Meem {
    pub program: String,
    pub source: &'static str,
}

/// المجمّع: من الإعدادات أولاً، ثم PATH. لا افتراض لأي مجلد بجانب المحرر أو المشروع.
pub fn resolve_meem(settings: &Settings) -> Result<Meem, String> {
    resolve_meem_in(settings, &std::env::var("PATH").unwrap_or_default())
}

pub fn resolve_meem_in(settings: &Settings, path_var: &str) -> Result<Meem, String> {
    if let Some(custom) = settings.meem_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return if Path::new(custom).is_file() {
            Ok(Meem { program: custom.to_string(), source: "settings" })
        } else {
            Err(format!("مسار meem في الإعدادات لا يشير إلى ملف: {custom}\nصحّحه في الإعدادات (⚙) أو أفرغه ليُبحث عنه في PATH."))
        };
    }
    find_in_path(path_var)
        .map(|p| Meem { program: p.to_string_lossy().to_string(), source: "path" })
        .ok_or_else(|| INSTALL_STEPS.to_string())
}

#[derive(Serialize, Default, Debug)]
pub struct EnvInfo {
    /// مسار الأمر meem ومن أين أُخذ ("settings" أو "path").
    pub meem: String,
    pub source: String,
    pub version: String,
    /// رقم عقد الأدوات عند المجمّع، وما يدعمه المحرر.
    pub contract: Option<u64>,
    pub supported_contract: u64,
    pub python: String,
    pub llvmlite: String,
    /// المجمّع موجود وعقده يوافق المحرر.
    pub ok: bool,
    /// meem غير موجود أصلاً (تُعرض خطوات التثبيت).
    pub missing: bool,
    pub error: Option<String>,
}

/// يقرأ خرج `meem --version --json` ويقارن رقم العقد بما يدعمه المحرر.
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

/// معلومات شريط الحالة: أين المجمّع، إصداره، وهل يوافق عقده المحرر.
#[tauri::command]
pub async fn env_info(state: State<'_, AppState>) -> Result<EnvInfo, String> {
    let settings = state.settings.lock().unwrap().clone();
    let mut info = EnvInfo { supported_contract: SUPPORTED_CONTRACT, ..Default::default() };
    let meem = match resolve_meem(&settings) {
        Ok(m) => m,
        Err(e) => {
            info.missing = settings.meem_path.is_none();
            info.error = Some(e);
            return Ok(info);
        }
    };
    info.meem = meem.program.clone();
    info.source = meem.source.to_string();
    match Command::new(&meem.program).args(["--version", "--json"]).stdin(Stdio::null()).output() {
        Ok(out) if out.status.success() => read_version(&String::from_utf8_lossy(&out.stdout), &mut info),
        Ok(out) => {
            let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
            info.error = Some(format!(
                "تعذّر تشغيل «{} --version --json»: {}",
                meem.program,
                text.trim().lines().last().unwrap_or("بلا رسالة")
            ));
        }
        Err(e) => info.error = Some(format!("تعذّر تشغيل «{}»: {e}", meem.program)),
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-meem-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn finds_meem_in_settings_first_then_path_and_never_guesses() {
        let (a, b) = (temp("a"), temp("b"));
        let name = executable_names()[0];
        fs::write(b.join(name), "").unwrap();
        let path_var = std::env::join_paths([a.clone(), b.clone()]).unwrap().to_string_lossy().to_string();
        // من PATH
        let found = resolve_meem_in(&Settings::default(), &path_var).unwrap();
        assert_eq!((found.program.as_str(), found.source), (b.join(name).to_string_lossy().as_ref(), "path"));
        // الإعدادات تغلب PATH
        let custom = a.join("meem-خاص");
        fs::write(&custom, "").unwrap();
        let settings = Settings { meem_path: Some(custom.to_string_lossy().to_string()), ..Default::default() };
        assert_eq!(resolve_meem_in(&settings, &path_var).unwrap().source, "settings");
        // مسار في الإعدادات لا وجود له: خطأ واضح، لا رجوع صامت إلى PATH
        let wrong = Settings { meem_path: Some("/لا/وجود/له/meem".into()), ..Default::default() };
        assert!(resolve_meem_in(&wrong, &path_var).unwrap_err().contains("الإعدادات"));
        // لا في الإعدادات ولا في PATH: خطوات التثبيت، ولو كان مجلد المشروع يحوي المجمّع
        let project = Settings { project_dir: Some(b.to_string_lossy().to_string()), ..Default::default() };
        let error = resolve_meem_in(&project, &a.to_string_lossy()).unwrap_err();
        assert!(error.contains("install.py") && error.contains("PATH") && error.contains("الإعدادات"), "{error}");
        assert!(find_in_path("").is_none());
        for dir in [a, b] {
            let _ = fs::remove_dir_all(dir);
        }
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
    }
}
