//! الإعدادات المحفوظة (مجلد المشروع، المفسّر، المهلة) واكتشاف بيئة بايثون.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::AppState;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// المجلد الذي تُعرض ملفاته (.م) ويُشغَّل البرنامج منه.
    pub project_dir: Option<String>,
    /// المجلد الذي يحتوي حزمة my_compiler. يُضبط تلقائياً عند فتح مشروع يحتويها،
    /// ويبقى كما هو عند فتح مجلد برامج لا يحتوي المجمّع.
    pub compiler_root: Option<String>,
    /// مسار مفسّر بايثون يحدده المستخدم؛ فارغ = الاكتشاف التلقائي.
    pub interpreter: Option<String>,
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
    /// وضع التشغيل: "dev" (تطوير، الافتراضي) أو "final" (نهائي: بلا خيارات التطوير).
    pub run_profile: String,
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
    clean.interpreter = clean.interpreter.filter(|s| !s.trim().is_empty());
    clean.shell = clean.shell.filter(|s| !s.trim().is_empty());
    clean.meem_path = clean.meem_path.filter(|s| !s.trim().is_empty());
    clean.terminal_font = clean.terminal_font.filter(|s| !s.trim().is_empty());
    clean.extra_args = clean.extra_args.trim().to_string();
    crate::options::extra_args(&clean)?;      // وسائط حرة غير صالحة تُرفض عند الحفظ لا عند التشغيل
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
    let path = Path::new(&dir);
    if !path.is_dir() {
        return Err(format!("المجلد غير موجود: {dir}"));
    }
    let mut settings = state.settings.lock().unwrap().clone();
    settings.project_dir = Some(dir.clone());
    if path.join("my_compiler").is_dir() {
        settings.compiler_root = Some(dir);
    }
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

    /// المجلد الذي يُضاف إلى PYTHONPATH ليجد بايثون حزمة my_compiler.
    pub fn compiler_root_path(&self) -> Option<PathBuf> {
        let project = self.project_dir.as_deref().map(PathBuf::from);
        if let Some(p) = &project {
            if p.join("my_compiler").is_dir() {
                return project;
            }
        }
        self.compiler_root.as_deref().map(PathBuf::from).or(project)
    }
}

/// المفسّر المختار وسبب اختياره: "custom" (من الإعدادات)، "env" (بيئة .env)، "path".
pub struct Interpreter {
    pub program: String,
    pub source: &'static str,
}

fn venv_python(root: &Path) -> Option<PathBuf> {
    let candidate = if cfg!(windows) {
        root.join(".env").join("Scripts").join("python.exe")
    } else {
        root.join(".env").join("bin").join("python")
    };
    candidate.is_file().then_some(candidate)
}

fn runs(program: &str) -> bool {
    Command::new(program)
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

pub fn resolve_interpreter(settings: &Settings) -> Result<Interpreter, String> {
    if let Some(custom) = settings.interpreter.as_deref().filter(|s| !s.trim().is_empty()) {
        return Ok(Interpreter { program: custom.to_string(), source: "custom" });
    }
    // بيئة .env داخل المشروع أولاً، ثم بجانب المجمّع إن كان في مجلد آخر
    let roots = [settings.project_dir.as_deref().map(PathBuf::from), settings.compiler_root_path()];
    for root in roots.iter().flatten() {
        if let Some(python) = venv_python(root) {
            return Ok(Interpreter { program: python.to_string_lossy().to_string(), source: "env" });
        }
    }
    for name in ["python3", "python"] {
        if runs(name) {
            return Ok(Interpreter { program: name.to_string(), source: "path" });
        }
    }
    Err("لم يُعثر على مفسّر بايثون: لا توجد بيئة .env في المشروع ولا python3 أو python في PATH".into())
}

#[derive(Serialize, Default)]
pub struct EnvInfo {
    pub interpreter: String,
    pub source: String,
    pub python_version: String,
    pub llvmlite_version: String,
    pub compiler_found: bool,
    pub error: Option<String>,
}

/// معلومات شريط الحالة: المفسّر وإصداره وإصدار llvmlite وهل حزمة المجمّع متاحة.
#[tauri::command]
pub async fn env_info(state: State<'_, AppState>) -> Result<EnvInfo, String> {
    let settings = state.settings.lock().unwrap().clone();
    let interpreter = match resolve_interpreter(&settings) {
        Ok(i) => i,
        Err(e) => return Ok(EnvInfo { error: Some(e), ..Default::default() }),
    };
    let mut info = EnvInfo {
        interpreter: interpreter.program.clone(),
        source: interpreter.source.to_string(),
        ..Default::default()
    };
    let probe = "import sys\nprint(sys.version.split()[0])\ntry:\n    import llvmlite\n    print(llvmlite.__version__)\nexcept Exception:\n    print('')\ntry:\n    import my_compiler\n    print('1')\nexcept Exception:\n    print('0')\n";
    let mut cmd = Command::new(&interpreter.program);
    cmd.arg("-c").arg(probe).env("PYTHONUTF8", "1").stdin(Stdio::null());
    if let Some(root) = settings.compiler_root_path() {
        cmd.env("PYTHONPATH", &root).current_dir(&root);
    }
    match cmd.output() {
        Ok(out) if out.status.success() => {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut lines = text.lines();
            info.python_version = lines.next().unwrap_or("").trim().to_string();
            info.llvmlite_version = lines.next().unwrap_or("").trim().to_string();
            info.compiler_found = lines.next().unwrap_or("0").trim() == "1";
            if info.llvmlite_version.is_empty() {
                info.error = Some("مكتبة llvmlite غير مثبتة في هذا المفسّر".into());
            } else if !info.compiler_found {
                info.error = Some("حزمة my_compiler غير موجودة في مجلد المشروع".into());
            }
        }
        Ok(out) => {
            info.error = Some(format!("تعذّر تشغيل المفسّر: {}", String::from_utf8_lossy(&out.stderr).trim()));
        }
        Err(e) => info.error = Some(format!("تعذّر تشغيل المفسّر '{}': {e}", interpreter.program)),
    }
    Ok(info)
}
