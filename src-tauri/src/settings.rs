//! الإعدادات المحفوظة وحالة كل مشروع. (المجمّع: compiler.rs)

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;


#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// المجلد الذي تُعرض ملفاته (.م) وتُفتح فيه الطرفية.
    pub project_dir: Option<String>,
    /// «مجمّع مخصص» (مسار منفِّذ meem) يستبدل المضمَّن في المحرر، للتطوير؛ فارغ = المضمَّن.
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
    let dir = settings.project_dir.clone().ok_or("No project folder is open yet")?;
    let mut clean = project;
    clean.main_file = clean.main_file.filter(|f| crate::files::validate_name(f).is_ok());
    clean.expanded.retain(|d| !d.is_empty() && crate::tree::check_relative(d).is_ok());
    clean.expanded.truncate(2000);
    settings.projects.insert(dir, clean);
    persist(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

/// اسم مجلد الإعدادات تحت مجلد إعدادات المستخدم: الاسم التقني للمحرر (productName في tauri.conf.json).
pub const CONFIG_DIR_NAME: &str = "meem-editor";

fn settings_path(app: &AppHandle) -> Option<PathBuf> {
    // MCE_CONFIG_DIR يعزل إعدادات الاختبارات الآلية عن إعدادات المستخدم. وإلا فمجلد باسم المحرر التقني
    // (‎~/.config/meem-editor‎) لا بمعرّفه (org.meemlang.editor)
    let dir = match std::env::var("MCE_CONFIG_DIR") {
        Ok(d) if !d.is_empty() => PathBuf::from(d),
        _ => app.path().config_dir().ok()?.join(CONFIG_DIR_NAME),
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
    let path = settings_path(app).ok_or("Could not find the settings folder")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Could not create the settings folder: {e}"))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| format!("Could not save the settings: {e}"))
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
    // الواجهة يسارية منذ 0.6.0: لوحة الطرفية من اليسار دائماً
    clean.terminal_side = "ltr".into();
    if clean.run_profile != "final" {
        clean.run_profile = "dev".into();
    }
    persist(&app, &clean)?;
    let changed = {
        let mut current = state.settings.lock().unwrap();
        let changed = current.meem_path != clean.meem_path;
        *current = clean.clone();
        changed
    };
    if changed {
        crate::compiler::Compiler::start_check(&app);      // مجمّع آخر: يُفحص من جديد في الخلفية
    }
    Ok(clean)
}

/// يفتح مربع اختيار مجلد النظام. (أمر غير متزامن كي لا يُحجز الخيط الرئيسي.)
#[tauri::command]
pub async fn pick_project_dir(app: AppHandle) -> Result<Option<String>, String> {
    let picked = app.dialog().file().set_title("Choose the project folder").blocking_pick_folder();
    match picked {
        None => Ok(None),
        Some(p) => {
            let path = p.into_path().map_err(|e| format!("Not a valid path: {e}"))?;
            Ok(Some(path.to_string_lossy().to_string()))
        }
    }
}

/// يجعل المجلد مشروعاً حالياً ويحفظه في الإعدادات.
#[tauri::command]
pub fn open_project(app: AppHandle, state: State<AppState>, dir: String) -> Result<Settings, String> {
    if !Path::new(&dir).is_dir() {
        return Err(format!("The folder does not exist: {dir}"));
    }
    let mut settings = state.settings.lock().unwrap().clone();
    settings.project_dir = Some(dir);
    persist(&app, &settings)?;
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

impl Settings {
    pub fn project_path(&self) -> Result<PathBuf, String> {
        let dir = self.project_dir.as_deref().ok_or("No project folder is open yet")?;
        let path = PathBuf::from(dir);
        if path.is_dir() {
            Ok(path)
        } else {
            Err(format!("The project folder does not exist: {dir}"))
        }
    }
}
