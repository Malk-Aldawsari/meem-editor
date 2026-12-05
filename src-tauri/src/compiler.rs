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
pub const SUPPORTED_CONTRACT: u64 = 2;
/// أقدم عقد ما زال المحرر يعمل به (مجمّع مخصص أقدم): العقد 2 حذف حقلاً (deprecated) وأضاف id، والمحرر لا يحتاج
/// أياً منهما ليعمل، فالعقد 1 (حتى 0.7.x) مقبول.
pub const MIN_SUPPORTED_CONTRACT: u64 = 1;
/// إصدار الحزمة المضمَّنة وعقدها كما ثُبّتا في src-tauri/meem-bundle.json (يقرؤه build.rs).
pub const PINNED_VERSION: &str = env!("MEEM_PIN_VERSION");
const PINNED_CONTRACT: &str = env!("MEEM_PIN_CONTRACT");
/// إيداع المجمّع الذي بُنيت منه الحزمة المثبَّتة (فارغ إن لم يُسجَّل).
pub const PINNED_COMMIT: &str = env!("MEEM_PIN_COMMIT");

/// هل الحزمة المضمَّنة من إيداع غير المثبَّت؟ (لا يُحكم إن لم يذكر أحدهما إيداعه.)
pub fn other_commit(bundle: &str, pinned: &str) -> bool {
    !bundle.is_empty() && !pinned.is_empty() && bundle != pinned
}

const fn parse_u64(text: &str) -> u64 {
    let bytes = text.as_bytes();
    let mut value = 0u64;
    let mut i = 0;
    while i < bytes.len() {
        assert!(bytes[i].is_ascii_digit(), "meem-bundle.json: contract is not a number");
        value = value * 10 + (bytes[i] - b'0') as u64;
        i += 1;
    }
    value
}
// البناء يُرفض إن ثُبّتت حزمة بعقد غير الذي كُتب له المحرر
const _: () = assert!(
    parse_u64(PINNED_CONTRACT) == SUPPORTED_CONTRACT,
    "meem-bundle.json: the pinned bundle's contract differs from SUPPORTED_CONTRACT in compiler.rs"
);

pub fn exe_name() -> &'static str {
    if cfg!(windows) { "meem.exe" } else { "meem" }
}

/// أين يُبحث عن الحزمة المضمَّنة وما وُجد: المجلد إن وُجدت، ومصدره، وإلا ما يجب فعله بالأمر الدقيق.
#[derive(Clone, Debug, Default)]
pub struct Bundled {
    pub dir: Option<PathBuf>,
    /// "resources" موارد التطبيق المثبَّت، "env" المتغير MEEM_BUNDLE، "pinned" النسخة المثبَّتة في ‎../.bundles‎.
    pub origin: &'static str,
    /// حين لا توجد: الرسالة التي تشرح السبب والأمر الذي يُنفَّذ.
    pub help: String,
}

fn has_meem(dir: &Path) -> bool {
    dir.join(exe_name()).is_file()
}

/// نسخة الإصدار: الحزمة في موارد التطبيق بجوار المنفِّذ المثبَّت، ولا مكان غيرها.
fn bundled_release(resources: Option<PathBuf>) -> Bundled {
    match resources.map(|dir| dir.join("meem")) {
        Some(dir) if has_meem(&dir) => Bundled { dir: Some(dir), origin: "resources", help: String::new() },
        Some(dir) => Bundled {
            dir: None,
            origin: "resources",
            help: format!(
                "The editor installation is damaged: the bundled compiler is missing from\n  {}\nReinstall the editor.",
                dir.join(exe_name()).display()
            ),
        },
        None => Bundled {
            dir: None,
            origin: "resources",
            help: "The editor installation is damaged: could not find the application resources folder that holds the bundled compiler. Reinstall the editor.".into(),
        },
    }
}

/// نسخة التطوير (npm run tauri dev) تجد الحزمة وحدها بهذا الترتيب: المتغير MEEM_BUNDLE، ثم النسخة المثبَّتة في
/// ‎../.bundles‎ (بجوار مجلد المحرر، أو في MEEM_BUNDLES) بالاسم المكتوب في meem-bundle.json. وإن لم توجد فالرسالة
/// تذكر الأمر الدقيق لكل حالة. editor: مجلد مصدر المحرر.
pub fn bundled_dev(env_bundle: Option<String>, env_bundles: Option<String>, editor: &Path, pin_name: &str) -> Bundled {
    if let Some(value) = env_bundle.filter(|v| !v.trim().is_empty()) {
        let dir = PathBuf::from(&value);
        return if has_meem(&dir) {
            Bundled { dir: Some(dir), origin: "env", help: String::new() }
        } else {
            Bundled {
                dir: None,
                origin: "env",
                help: format!(
                    "MEEM_BUNDLE points to\n  {value}\nwhich has no {} executable. Fix the path (the bundle folder itself, which has meem and _internal), \
or remove the variable to use what is in ../.bundles:\n  unset MEEM_BUNDLE",
                    exe_name()
                ),
            }
        };
    }
    let home = env_bundles.filter(|v| !v.trim().is_empty()).map(PathBuf::from).unwrap_or_else(|| editor.join("..").join(".bundles"));
    let pinned = home.join(pin_name).join("bundle");
    if !pin_name.is_empty() && has_meem(&pinned) {
        // المسار الحقيقي (بلا «..»): هو ما يظهر في الواجهة ويُضاف إلى PATH الطرفية
        let dir = pinned.canonicalize().unwrap_or(pinned);
        return Bundled { dir: Some(dir), origin: "pinned", help: String::new() };
    }
    // لا حزمة: ما الأمر الذي يوجدها؟
    let compiler = editor.join("..").join("my_compiler");
    let built = std::fs::read_dir(compiler.join("dist")).ok().is_some_and(|entries| entries.flatten().any(|e| has_meem(&e.path())));
    let others: Vec<String> = std::fs::read_dir(&home)
        .ok()
        .map(|entries| entries.flatten().filter(|e| has_meem(&e.path().join("bundle"))).filter_map(|e| e.file_name().into_string().ok()).collect())
        .unwrap_or_default();
    let root = editor.display();
    let mut help = if pin_name.is_empty() {
        "No compiler bundle is pinned for this editor (src-tauri/meem-bundle.json has no copy name).".to_string()
    } else {
        format!("The pinned compiler bundle \"{pin_name}\" is not in\n  {}", home.display())
    };
    if !others.is_empty() {
        help.push_str(&format!("\n(found there: {})", others.join(", ")));
    }
    help.push_str("\nRun from the editor folder:\n");
    if built {
        help.push_str(&format!("  cd {root} && scripts/pin-bundle.sh\n(the compiler repository has a built bundle: this copies and pins it.)"));
    } else if compiler.join("scripts").join("build-bundle.sh").is_file() {
        help.push_str(&format!(
            "  (cd {} && scripts/build-bundle.sh) && cd {root} && scripts/pin-bundle.sh\n(the bundle is built in the compiler repository first, then pinned for the editor.)",
            compiler.display()
        ));
    } else {
        help.push_str(&format!(
            "  cd {root} && scripts/pin-bundle.sh /path/to/my_compiler\n(no compiler repository next to the editor: give its path, with the output of scripts/build-bundle.sh in it.)"
        ));
    }
    help.push_str("\nOr run on a ready bundle:  MEEM_BUNDLE=/path/to/bundle npm run tauri dev\nOr set a custom compiler (a meem executable) in Settings ⚙.");
    Bundled { dir: None, origin: "pinned", help }
}

/// الحزمة المضمَّنة لهذا التشغيل.
pub fn bundled(app: &AppHandle) -> Bundled {
    if cfg!(debug_assertions) {
        let editor = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap_or(Path::new("."));
        bundled_dev(std::env::var("MEEM_BUNDLE").ok(), std::env::var("MEEM_BUNDLES").ok(), editor, env!("MEEM_PIN_NAME"))
    } else {
        bundled_release(app.path().resource_dir().ok())
    }
}

/// المنفِّذ meem ومن أين هو: "bundled" (المضمَّن) أو "custom" (مجمّع مخصص من الإعدادات)، ومجلده.
#[derive(Clone, Debug, PartialEq)]
pub struct Meem {
    pub program: String,
    pub source: &'static str,
    pub dir: PathBuf,
}

/// المجمّع المخصص إن حُدّد في الإعدادات، وإلا المضمَّن. لا رجوع صامت من أحدهما إلى الآخر ولا إلى PATH.
pub fn resolve(settings: &Settings, bundled: &Bundled) -> Result<Meem, String> {
    if let Some(custom) = settings.meem_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let path = Path::new(custom);
        return if path.is_file() {
            Ok(Meem { program: custom.to_string(), source: "custom", dir: path.parent().unwrap_or(Path::new(".")).to_path_buf() })
        } else {
            Err(format!(
                "The custom compiler in the settings does not point to a file: {custom}\nFix it in Settings (⚙) or clear it to use the bundled compiler."
            ))
        };
    }
    match &bundled.dir {
        Some(dir) => Ok(Meem { program: dir.join(exe_name()).to_string_lossy().to_string(), source: "bundled", dir: dir.clone() }),
        None => Err(bundled.help.clone()),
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
    /// من أين جاءت الحزمة المضمَّنة: "resources" (تطبيق مثبَّت)، "env" (MEEM_BUNDLE)، "pinned" (‎../.bundles‎).
    pub origin: String,
    pub version: String,
    /// رقم البناء (الإصدار + الإيداع، مثل 0.4.0+583fb05) وإيداعه، إن ذكرهما المجمّع.
    pub build: String,
    pub commit: String,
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
            "The compiler does not understand \"meem --version --json\": it is older than the tools contract the editor needs. Update the compiler.".into(),
        );
        return;
    };
    let text = |key: &str| value.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
    info.version = text("version");
    info.build = text("build");
    info.commit = text("commit");
    info.python = text("python");
    info.llvmlite = text("llvmlite");
    info.contract = value.get("contract").and_then(|v| v.as_u64());
    match info.contract {
        Some(c) if (MIN_SUPPORTED_CONTRACT..=SUPPORTED_CONTRACT).contains(&c) => info.ok = true,
        Some(c) if c > SUPPORTED_CONTRACT => {
            info.error = Some(format!(
                "The compiler (meem {}) has tools contract {c}, and the editor supports contract {SUPPORTED_CONTRACT}: the compiler is newer than the editor. \
Update the editor, or use a compiler with contract {SUPPORTED_CONTRACT}.",
                info.version
            ));
        }
        Some(c) => {
            info.error = Some(format!(
                "The compiler (meem {}) has tools contract {c}, and the editor needs contract {MIN_SUPPORTED_CONTRACT} or newer: the compiler is older than the editor. Update the compiler.",
                info.version
            ));
        }
        None => info.error = Some("The output of \"meem --version --json\" has no contract number. Update the compiler.".into()),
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
/// خرج أمر قصير: stdout (حيث JSON والنتيجة) و stderr (حيث التحذيرات والأخطاء النصية) منفصلين.
struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

impl Ran {
    /// نص للعرض في رسالة خطأ: كل ما طُبع.
    fn all(&self) -> String {
        format!("{}{}", self.stdout, self.stderr)
    }
}

fn run_with_timeout(mut cmd: Command, limit: Duration) -> Result<Ran, String> {
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(_) => break,
            None if started.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("did not finish within {} seconds", limit.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(15)),
        }
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    Ok(Ran {
        ok: out.status.success(),
        stdout: String::from_utf8_lossy(&out.stdout).to_string(),
        stderr: String::from_utf8_lossy(&out.stderr).to_string(),
    })
}

/// الفحص كله (يُجرى في خيط خلفي): وجود المنفِّذ، إصداره وعقده، ثم الفحص الذاتي.
pub fn inspect(settings: &Settings, bundled: &Bundled) -> (Option<Meem>, EnvInfo) {
    let mut info = EnvInfo {
        supported_contract: SUPPORTED_CONTRACT, pinned_version: PINNED_VERSION.into(), origin: bundled.origin.into(), ..Default::default()
    };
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
    let what = if meem.source == "bundled" { "the bundled compiler" } else { "the custom compiler" };
    let damaged = if meem.source == "bundled" { "The editor installation is damaged: " } else { "" };
    let last = |text: &str| text.trim().lines().last().unwrap_or("no message").trim().to_string();
    match run_with_timeout(quiet(&meem.program, &["--version", "--json"]), Duration::from_secs(60)) {
        // JSON يُقرأ من stdout وحده: ما يطبعه المجمّع على stderr (تحذير مثلاً) لا يفسد تحليله
        Ok(ran) if ran.ok => read_version(&ran.stdout, &mut info),
        Ok(ran) => info.error = Some(format!("{damaged}could not run {what} (\"{} --version --json\"): {}", meem.program, last(&ran.all()))),
        Err(e) => info.error = Some(format!("{damaged}could not run {what} (\"{}\"): {e}", meem.program)),
    }
    if !info.ok {
        return (Some(meem), info);
    }
    // حزمة وجّه إليها المطوّر صراحةً بـ MEEM_BUNDLE (للعمل على حزمة لم تُثبَّت بعد) لا تُقارن بالمثبَّتة
    let pinned_expected = meem.source == "bundled" && bundled.origin != "env";
    if pinned_expected && info.version != PINNED_VERSION {
        info.ok = false;
        info.error = Some(format!(
            "The editor installation is damaged: the bundled compiler is version {} and the editor was built with version {PINNED_VERSION}. Reinstall the editor.",
            info.version
        ));
        return (Some(meem), info);
    }
    if pinned_expected && other_commit(&info.commit, PINNED_COMMIT) {
        info.ok = false;
        let short = |c: &str| c.chars().take(8).collect::<String>();
        info.error = Some(format!(
            "The bundled compiler is from commit {} and the editor was built with commit {} (same version {}). {}",
            short(&info.commit),
            short(PINNED_COMMIT),
            info.version,
            if bundled.origin == "resources" { "The editor installation is damaged: reinstall it." } else { "Pin the current bundle: scripts/pin-bundle.sh, or point MEEM_BUNDLE to the pinned bundle." }
        ));
        return (Some(meem), info);
    }
    match run_with_timeout(quiet(&meem.program, &["--self-test"]), Duration::from_secs(120)) {
        // سطر النجاح على stdout (للعرض فقط، لا يُحلَّل)؛ والحكم برمز الخروج
        Ok(ran) if ran.ok => info.self_test = last(if ran.stdout.trim().is_empty() { &ran.stderr } else { &ran.stdout }),
        Ok(ran) => {
            info.ok = false;
            info.error = Some(format!("{damaged}the self-check of {what} failed (meem --self-test):\n{}", ran.all().trim()));
        }
        Err(e) => {
            info.ok = false;
            info.error = Some(format!("{damaged}the self-check of {what} (meem --self-test): {e}"));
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
        let bundled = bundled(app);
        let _ = app.emit("compiler-status", state.compiler.info());
        let app = app.clone();
        std::thread::spawn(move || {
            let result = inspect(&settings, &bundled);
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
                    _ => Err(info.error.clone().unwrap_or_else(|| "The compiler is not available".into())),
                };
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err("The compiler check has not finished".into());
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
    /// رخصة ميم (نصها العربي، LICENSE في جذر الحزمة المضمَّنة): تشمل المجمّع والمحرر. من المضمَّنة دائماً، ولو
    /// استُعمل مجمّع مخصص.
    pub license: Option<String>,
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
        // الترجمة الإنجليزية (LICENSE.en) للعرض في الواجهة الإنجليزية، والعربي (LICENSE، النص المعتمد) إن غابت
        license: bundled(&app).dir.and_then(|d| std::fs::read_to_string(d.join("LICENSE.en")).or_else(|_| std::fs::read_to_string(d.join("LICENSE"))).ok()),
    }
}

/// نص رخصة واحدة من مجلد licenses/ بجوار المجمّع.
#[tauri::command(async)]
pub fn about_license(state: State<AppState>, name: String) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) || name.starts_with('.') {
        return Err("Not a valid license file name".into());
    }
    let dir = compiler_dir(&state).ok_or("No compiler")?;
    let path = dir.join("licenses").join(&name);
    if std::fs::metadata(&path).map(|m| m.len() > 4 * 1024 * 1024).unwrap_or(true) {
        return Err(format!("Could not read the license '{name}'"));
    }
    std::fs::read(&path).map(|bytes| String::from_utf8_lossy(&bytes).to_string()).map_err(|e| format!("Could not read the license '{name}': {e}"))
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

    /// يحذف مجلدات temp() التي أنشأها الاختبار (لا يُترك شيء في ‎/tmp‎).
    fn clean(tags: &[&str]) {
        for tag in tags {
            let _ = fs::remove_dir_all(std::env::temp_dir().join(format!("mce-compiler-test-{}-{tag}", std::process::id())));
        }
    }

    /// حزمة مضمَّنة موجودة في dir.
    fn at(dir: &Path) -> Bundled {
        Bundled { dir: Some(dir.to_path_buf()), origin: "resources", help: String::new() }
    }

    #[test]
    fn dev_build_finds_the_bundle_by_itself_or_says_exactly_what_to_run() {
        let root = temp("dev");
        let editor = root.join("my-code-editor");
        fs::create_dir_all(&editor).unwrap();
        let pin = "meem-0.4.0-abc-linux-x86_64";
        // لا شيء: لا مستودع مجمّع بجوار المحرر
        let none = bundled_dev(None, None, &editor, pin);
        assert!(none.dir.is_none() && none.help.contains("scripts/pin-bundle.sh /path/to/my_compiler") && none.help.contains(pin), "{}", none.help);
        assert!(none.help.contains("MEEM_BUNDLE=") && none.help.contains("custom compiler"));
        // مستودع المجمّع موجود بلا حزمة مبنية: ابنِ ثم ثبّت
        fs::create_dir_all(root.join("my_compiler/scripts")).unwrap();
        fs::write(root.join("my_compiler/scripts/build-bundle.sh"), "").unwrap();
        let unbuilt = bundled_dev(None, None, &editor, pin);
        assert!(unbuilt.help.contains("scripts/build-bundle.sh) && cd") && unbuilt.help.contains("scripts/pin-bundle.sh"), "{}", unbuilt.help);
        // حزمة مبنية لم تُثبَّت: ثبّتها
        fs::create_dir_all(root.join("my_compiler/dist/meem-linux-x86_64")).unwrap();
        fs::write(root.join("my_compiler/dist/meem-linux-x86_64").join(exe_name()), "").unwrap();
        let unpinned = bundled_dev(None, None, &editor, pin);
        assert!(unpinned.help.contains("&& scripts/pin-bundle.sh\n") && !unpinned.help.contains("build-bundle.sh"), "{}", unpinned.help);
        // نسخة أخرى مثبَّتة غير المطلوبة: تُذكر
        fs::create_dir_all(root.join(".bundles/meem-قديمة/bundle")).unwrap();
        fs::write(root.join(".bundles/meem-قديمة/bundle").join(exe_name()), "").unwrap();
        assert!(bundled_dev(None, None, &editor, pin).help.contains("found there: meem-قديمة"));
        // النسخة المثبَّتة موجودة: تُستعمل وحدها بلا متغيرات
        let pinned = root.join(".bundles").join(pin).join("bundle");
        fs::create_dir_all(&pinned).unwrap();
        fs::write(pinned.join(exe_name()), "").unwrap();
        let found = bundled_dev(None, None, &editor, pin);
        assert_eq!((found.origin, found.dir.as_deref().map(|d| d.ends_with(format!("{pin}/bundle")))), ("pinned", Some(true)));
        assert_eq!(bundled_dev(Some("  ".into()), Some(String::new()), &editor, pin).origin, "pinned");
        // MEEM_BUNDLE يسبقها
        let other = temp("dev-env");
        fs::write(other.join(exe_name()), "").unwrap();
        let by_env = bundled_dev(Some(other.to_string_lossy().to_string()), None, &editor, pin);
        assert_eq!((by_env.origin, by_env.dir.as_deref()), ("env", Some(other.as_path())));
        // MEEM_BUNDLE خاطئ: خطأ يسمّيه، لا رجوع صامت إلى المثبَّتة
        let wrong = bundled_dev(Some("/لا/وجود".into()), None, &editor, pin);
        assert!(wrong.dir.is_none() && wrong.help.contains("MEEM_BUNDLE points to") && wrong.help.contains("unset MEEM_BUNDLE"), "{}", wrong.help);
        // MEEM_BUNDLES يغيّر مكان النسخ المثبَّتة
        let elsewhere = temp("dev-home");
        fs::create_dir_all(elsewhere.join(pin).join("bundle")).unwrap();
        fs::write(elsewhere.join(pin).join("bundle").join(exe_name()), "").unwrap();
        assert!(bundled_dev(None, Some(elsewhere.to_string_lossy().to_string()), &editor, "x").dir.is_none());
        assert!(bundled_dev(None, Some(elsewhere.to_string_lossy().to_string()), &editor, pin).dir.unwrap().starts_with(&elsewhere));
        // المجمّع المخصص في الإعدادات يعمل ولو لم توجد حزمة
        let custom = root.join("meem-خاص");
        fs::write(&custom, "").unwrap();
        let settings = Settings { meem_path: Some(custom.to_string_lossy().to_string()), ..Default::default() };
        assert_eq!(resolve(&settings, &none).unwrap().source, "custom");
        assert_eq!(resolve(&Settings::default(), &none).unwrap_err(), none.help);
        clean(&["dev", "dev-env", "dev-home"]);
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
        let found = resolve(&Settings::default(), &at(&bundle)).unwrap();
        assert_eq!((found.source, found.dir.as_path()), ("bundled", bundle.as_path()));
        // المخصص يستبدله
        let custom = custom_dir.join("meem-خاص");
        fs::write(&custom, "").unwrap();
        let settings = Settings { meem_path: Some(custom.to_string_lossy().to_string()), ..Default::default() };
        let found = resolve(&settings, &at(&bundle)).unwrap();
        assert_eq!((found.source, found.dir.as_path()), ("custom", custom_dir.as_path()));
        // مخصص لا وجود له: خطأ واضح، لا رجوع صامت إلى المضمَّن
        let wrong = Settings { meem_path: Some("/لا/وجود/له/meem".into()), ..Default::default() };
        assert!(resolve(&wrong, &at(&bundle)).unwrap_err().contains("custom compiler"));
        // لا مضمَّن: «تثبيت تالف»، ولو كان meem في PATH أو في مجلد المشروع
        let old_path = std::env::var_os("PATH");
        std::env::set_var("PATH", &on_path);
        let project = Settings { project_dir: Some(on_path.to_string_lossy().to_string()), ..Default::default() };
        let error = resolve(&project, &bundled_release(Some(temp("empty")))).unwrap_err();
        if let Some(p) = old_path {
            std::env::set_var("PATH", p);
        }
        assert!(error.contains("installation is damaged") && error.contains("missing"), "{error}");
        assert!(resolve(&Settings::default(), &bundled_release(None)).unwrap_err().contains("installation is damaged"));
        clean(&["bundle", "custom", "empty", "path"]);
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
        assert!(!newer.ok && newer.error.as_deref().unwrap().contains("newer than the editor"));
        let older = check(r#"{"version":"0.1.0","contract":0}"#);
        assert!(!older.ok && older.error.as_deref().unwrap().contains("older than the editor"));
        // مجمّع 0.7.x (العقد 1) ما زال مقبولاً بعد 0.8.0 (العقد 2)
        let previous = check(&format!(r#"{{"version":"0.7.0","contract":{MIN_SUPPORTED_CONTRACT}}}"#));
        assert!(previous.ok && previous.error.is_none(), "{:?}", previous.error);
        assert!(check(r#"{"version":"0.4.0"}"#).error.unwrap().contains("contract"));
        assert!(check("meem 0.3.0").error.unwrap().contains("--version --json"));
        assert_eq!(parse_u64("12"), 12);
        // رقم البناء والإيداع يُقرآن إن وُجدا
        let built = check(&format!(r#"{{"version":"0.4.0","build":"0.4.0+583fb05","commit":"583fb052","contract":{SUPPORTED_CONTRACT}}}"#));
        assert_eq!((built.build.as_str(), built.commit.as_str()), ("0.4.0+583fb05", "583fb052"));
        assert!(other_commit("583fb052", "35c346d5") && !other_commit("583fb052", "583fb052"));
        assert!(!other_commit("", "35c346d5") && !other_commit("583fb052", ""), "لا يُحكم بلا إيداع");
    }

    #[cfg(unix)]
    #[test]
    fn inspection_reports_damage_clearly() {
        let version = format!(r#"{{"name":"meem","version":"{PINNED_VERSION}","contract":{SUPPORTED_CONTRACT},"python":"3","llvmlite":"0"}}"#);
        // سليم: العقد موافق والفحص الذاتي نجح
        let good = temp("good");
        script(&good, &format!("case \"$1\" in --version) echo '{version}';; --self-test) echo 'meem: الفحص الذاتي نجح';; esac"));
        let (meem, info) = inspect(&Settings::default(), &at(&good));
        assert!(info.ok && info.error.is_none(), "{info:?}");
        assert_eq!((info.source.as_str(), info.self_test.as_str()), ("bundled", "meem: الفحص الذاتي نجح"));
        assert_eq!(meem.unwrap().dir, good);
        // الفحص الذاتي فشل: «تثبيت تالف» ومعه رسالة المجمّع
        let broken = temp("broken");
        script(&broken, &format!("case \"$1\" in --version) echo '{version}';; --self-test) echo 'تعذّر تحميل LLVM' >&2; exit 1;; esac"));
        let (_, info) = inspect(&Settings::default(), &at(&broken));
        let error = info.error.unwrap();
        assert!(!info.ok && error.contains("installation is damaged") && error.contains("self-check") && error.contains("تعذّر تحميل LLVM"), "{error}");
        // إصدار غير الذي بُني عليه المحرر
        let other = temp("other");
        script(&other, &format!("echo '{{\"version\":\"0.0.1\",\"contract\":{SUPPORTED_CONTRACT}}}'"));
        let (_, info) = inspect(&Settings::default(), &at(&other));
        assert!(!info.ok && info.error.unwrap().contains("built with version"));
        // المنفِّذ لا يعمل أصلاً
        let dead = temp("dead");
        script(&dead, "echo 'خطأ في الإقلاع' >&2; exit 127");
        let (_, info) = inspect(&Settings::default(), &at(&dead));
        assert!(!info.ok && info.error.unwrap().contains("could not run the bundled compiler"));
        // مجمّع مخصص بعقد أحدث: رسالة العقد، بلا «تثبيت تالف»، ولا يُقارن إصداره بالمثبَّت
        let custom = temp("custom");
        let path = script(&custom, "echo '{\"version\":\"9.9.9\",\"contract\":99}'");
        let settings = Settings { meem_path: Some(path.to_string_lossy().to_string()), ..Default::default() };
        let (_, info) = inspect(&settings, &at(&good));
        let error = info.error.unwrap();
        assert!(info.source == "custom" && error.contains("newer than the editor") && !error.contains("damaged"), "{error}");
        // تحذير على stderr لا يفسد قراءة JSON من stdout
        let noisy = temp("noisy");
        script(&noisy, &format!("case \"$1\" in --version) echo 'تحذير: شيء' >&2; echo '{version}';; --self-test) echo 'ملاحظة' >&2; echo 'meem: الفحص الذاتي نجح';; esac"));
        let (_, info) = inspect(&Settings::default(), &at(&noisy));
        assert!(info.ok && info.self_test == "meem: الفحص الذاتي نجح", "{info:?}");
        // حزمة من MEEM_BUNDLE (غير مثبَّتة بعد) بإصدار آخر: تُقبل، فالمطوّر وجّه إليها صراحةً
        let (_, info) = inspect(&Settings::default(), &Bundled { dir: Some(other.clone()), origin: "env", help: String::new() });
        assert!(info.error.as_deref().map(|e| !e.contains("built with")).unwrap_or(true), "{info:?}");
        // غياب المضمَّن
        let (meem, info) = inspect(&Settings::default(), &bundled_release(Some(temp("none"))));
        assert!(meem.is_none() && info.missing && info.error.unwrap().contains("missing"));
        clean(&["broken", "custom", "dead", "good", "noisy", "none", "other"]);
    }
}
