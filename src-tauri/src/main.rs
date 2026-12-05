// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod compiler;
mod crashlog;
mod instance;
mod links;
mod recovery;
mod debug_input;
mod files;
mod language;
mod options;
mod settings;
mod terminal;
mod tree;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{Emitter, Manager, RunEvent, State, WindowEvent};

use settings::Settings;

/// الحالة المشتركة بين أوامر الواجهة.
pub struct AppState {
    pub settings: Mutex<Settings>,
    /// تجربة الطرفية (spike): الطرفيات المفتوحة.
    pub terminals: terminal::Terminals,
    /// المجمّع المستعمل ونتيجة فحصه (يجري في الخلفية عند البدء).
    pub compiler: compiler::Compiler,
    /// سجل تصحيح إدخال الطرفية (MEEM_DEBUG_INPUT)؛ معطّل بلا المتغير.
    pub input_debug: debug_input::InputDebug,
    /// مراقبة ملفات المشروع (شجرة المستكشف).
    pub tree: tree::TreeWatch,
    /// هل في الواجهة تعديلات غير محفوظة؟ (تحدّثها الواجهة؛ تُفحص عند طلب إغلاق النافذة)
    pub dirty: AtomicBool,
    pub allow_close: AtomicBool,
}

#[tauri::command]
fn set_dirty(state: State<AppState>, dirty: bool) {
    state.dirty.store(dirty, Ordering::SeqCst);
}

/// تستدعيه الواجهة بعد أن يؤكد المستخدم الإغلاق مع وجود تعديلات غير محفوظة.
#[tauri::command]
fn confirm_close(window: tauri::Window, state: State<AppState>) -> Result<(), String> {
    state.allow_close.store(true, Ordering::SeqCst);
    window.close().map_err(|e| format!("Could not close the window: {e}"))
}

/// سجل اختبارات التشغيل الآلي: لا يعمل إلا إذا حُدِّد ملف السجل بمتغير البيئة MCE_E2E_LOG.
#[tauri::command]
fn e2e_report(line: String) {
    use std::io::Write;
    if let Ok(path) = std::env::var("MCE_E2E_LOG") {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{line}");
        }
    }
}

/// اختبارات التشغيل الآلي (MCE_E2E_LOG وحده): يشغّل منفِّذ المحرر نفسه مرة ثانية بمسارات، كما يفعل النقر المزدوج على ملف
/// .م والمحرر يعمل؛ يرجع رمز خروجه (التشغيل الثاني يرسل الملفات إلى هذا ويخرج).
#[tauri::command(async)]
fn e2e_launch_second(paths: Vec<String>) -> Result<Option<i32>, String> {
    if std::env::var_os("MCE_E2E_LOG").is_none() {
        return Err("for automated tests only".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut child = std::process::Command::new(exe).args(paths).spawn().map_err(|e| e.to_string())?;
    let start = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(status.code());
        }
        if start.elapsed() > std::time::Duration::from_secs(20) {
            let _ = child.kill();
            return Err("the second launch did not exit within 20 seconds (did it open a second window?)".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

/// متغيرات البيئة التي ضبطها المحرر لنفسه لعرض WebKit (لا تُورَّث لصدفة الطرفية).
static OWN_ENV: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());

/// ما ضبطه المحرر لنفسه من متغيرات العرض.
pub fn own_render_env() -> Vec<&'static str> {
    OWN_ENV.lock().unwrap().clone()
}

/// هل يضبط المحرر WEBKIT_DISABLE_COMPOSITING_MODE=1؟ نعم في لينكس ما لم يحدده المستخدم بنفسه (أي قيمة) أو
/// يطلب إبقاء التركيب المسرَّع بـ MEEM_WEBKIT_COMPOSITING=1.
pub fn should_disable_compositing(linux: bool, existing: Option<&str>, keep: Option<&str>) -> bool {
    linux && existing.is_none() && !matches!(keep.map(str::trim), Some("1" | "true" | "yes" | "on"))
}

/// هل يضبط المحرر LIBGL_ALWAYS_SOFTWARE=1؟ في لينكس حين لا جهاز رسوميات يُفتح (لا ‎/dev/dri/renderD*‎: حاوية، آلة
/// افتراضية بلا تسريع، جلسة بعيدة)، وما لم يحدده المستخدم. بلا ذلك تفشل عملية WebKit في إنشاء سياق EGL وتبقى
/// النافذة فارغة (شوهد مع AppImage في حاوية بلا ‎/dev/dri‎).
pub fn should_use_software_gl(linux: bool, has_render_node: bool, existing: Option<&str>) -> bool {
    linux && !has_render_node && existing.is_none()
}

fn has_render_node() -> bool {
    std::fs::read_dir("/dev/dri")
        .map(|entries| entries.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
        .unwrap_or(false)
}

/// متغيرات عرض WebKitGTK يجب أن تُضبط قبل إنشاء أي نافذة، فتُضبط هنا أول main، ولا يحتاجها المستخدم في أمر التشغيل.
fn prepare_webkit() {
    let linux = cfg!(target_os = "linux");
    let mut own = OWN_ENV.lock().unwrap();
    let existing = std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").ok();
    let keep = std::env::var("MEEM_WEBKIT_COMPOSITING").ok();
    if should_disable_compositing(linux, existing.as_deref(), keep.as_deref()) {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        own.push("WEBKIT_DISABLE_COMPOSITING_MODE");
    }
    if should_use_software_gl(linux, linux && has_render_node(), std::env::var("LIBGL_ALWAYS_SOFTWARE").ok().as_deref()) {
        std::env::set_var("LIBGL_ALWAYS_SOFTWARE", "1");
        own.push("LIBGL_ALWAYS_SOFTWARE");
    }
}

#[cfg(test)]
mod tests {
    use super::{should_disable_compositing, should_use_software_gl};

    #[test]
    fn software_gl_only_without_a_render_device() {
        assert!(should_use_software_gl(true, false, None), "لينكس بلا جهاز رسوميات");
        assert!(!should_use_software_gl(true, true, None), "جهاز رسوميات موجود");
        assert!(!should_use_software_gl(true, false, Some("0")), "المستخدم حدّد القيمة");
        assert!(!should_use_software_gl(false, false, None), "غير لينكس");
    }

    #[test]
    fn compositing_is_disabled_on_linux_unless_the_user_decided() {
        assert!(should_disable_compositing(true, None, None));
        assert!(should_disable_compositing(true, None, Some("0")));
        assert!(!should_disable_compositing(false, None, None), "غير لينكس");
        assert!(!should_disable_compositing(true, Some("0"), None), "المستخدم حدّد القيمة");
        assert!(!should_disable_compositing(true, Some("1"), None), "مضبوط أصلاً");
        assert!(!should_disable_compositing(true, None, Some("1")), "طلب إبقاء التركيب المسرَّع");
    }
}

/// يفتح رابطاً في المتصفح الافتراضي للنظام أو مجلداً في مدير ملفاته (خارج المحرر). MCE_OPEN_LOG (للاختبارات): يُكتب
/// المطلوب في ذلك الملف بدل الفتح، فلا يُفتح متصفح ولا مدير ملفات أثناء الاختبار.
pub fn open_external(target: &str, is_url: bool) -> Result<(), String> {
    if let Ok(log) = std::env::var("MCE_OPEN_LOG") {
        if !log.is_empty() {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&log).map_err(|e| e.to_string())?;
            return writeln!(f, "{} {target}", if is_url { "url" } else { "path" }).map_err(|e| e.to_string());
        }
    }
    let result = if is_url {
        tauri_plugin_opener::open_url(target, None::<&str>)
    } else {
        tauri_plugin_opener::open_path(target, None::<&str>)
    };
    result.map_err(|e| format!("تعذّر الفتح: {e}"))
}

fn main() {
    // مثيل واحد: إن كان المحرر يعمل فالملفات الممرَّرة (النقر المزدوج على ملف .me) تُفتح فيه، وهذا التشغيل يخرج
    let socket = instance::socket_path();
    let cwd = std::env::current_dir().unwrap_or_default();
    let files = instance::path_args(std::env::args().skip(1), &cwd);
    let mut listener = match instance::claim(&socket, &files) {
        instance::Claim::Forwarded => return,
        instance::Claim::Primary(listener) => Some(listener),
        instance::Claim::Unavailable => None,
    };
    let primary = listener.is_some();
    prepare_webkit();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(move |app| {
            // أولاً: السجل وملتقط الأعطال، وهل انتهى التشغيل السابق على نحو غير متوقع
            let start = crashlog::install(app.handle());
            app.manage(crashlog::CrashState(Mutex::new(start)));
            app.manage(instance::PendingFiles(Mutex::new(files)));
            if let Some(listener) = listener.take() {
                instance::serve(listener, app.handle().clone());
            }
            let loaded = settings::load(app.handle());
            app.manage(AppState {
                settings: Mutex::new(loaded),
                terminals: terminal::Terminals::default(),
                tree: tree::TreeWatch::default(),
                compiler: compiler::Compiler::default(),
                input_debug: debug_input::InputDebug::from_env(),
                dirty: AtomicBool::new(false),
                allow_close: AtomicBool::new(false),
            });
            // الفحص الذاتي للمجمّع لا يؤخر ظهور الواجهة: يبدأ الآن في خيط خلفي
            compiler::Compiler::start_check(app.handle());
            // النافذة من هنا لا من tauri.conf.json: بيانات الواجهة (التخزين، ذاكرة WebKit المؤقتة) في مجلد باسم المحرر
            // التقني ‎~/.local/share/meem-editor‎ لا باسم معرّفه (dataDirectory في الإعدادات لا يُطبَّق على لينكس)
            let mut window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::default())
                .title("Meem Editor")
                .inner_size(800.0, 600.0);
            if let Some(dir) = crashlog::data_dir_for(app.handle()) {
                window = window.data_directory(dir);
            }
            window.build()?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if state.dirty.load(Ordering::SeqCst) && !state.allow_close.load(Ordering::SeqCst) {
                    // لا نغلق بصمت: الواجهة تعرض التحذير ثم تستدعي confirm_close إن وافق المستخدم
                    api.prevent_close();
                    let _ = window.emit("close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            settings::get_settings,
            settings::set_settings,
            settings::pick_project_dir,
            settings::open_project,
            settings::set_project_state,
            compiler::env_info,
            compiler::recheck_compiler,
            compiler::about_info,
            compiler::about_license,
            debug_input::debug_input_file,
            debug_input::debug_input_events,
            language::language_info,
            language::check_code,
            language::compiler_options,
            language::run_command,
            language::build_program,
            language::fix_code,
            language::module_info,
            language::standard_module_source,
            language::available_modules,
            terminal::term_open,
            terminal::term_write,
            terminal::term_has_compiler,
            terminal::term_resize,
            terminal::term_scroll,
            terminal::term_search,
            terminal::term_tail,
            terminal::term_redraw,
            terminal::term_busy,
            terminal::term_close,
            files::list_files,
            files::read_file,
            files::save_file,
            files::save_input,
            tree::tree_list,
            tree::tree_create,
            tree::tree_rename,
            tree::tree_copy,
            tree::tree_trash,
            tree::tree_delete,
            tree::tree_find,
            tree::tree_reveal,
            tree::tree_watch,
            crashlog::crash_status,
            crashlog::log_frontend_error,
            crashlog::crash_log_tail,
            crashlog::open_log_dir,
            crashlog::debug_crash,
            recovery::recovery_save,
            recovery::recovery_drop,
            recovery::recovery_list,
            recovery::recovery_read,
            links::open_site_url,
            instance::take_open_files,
            instance::open_targets,
            e2e_launch_second,
            set_dirty,
            confirm_close,
            e2e_report,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |app_handle, event| {
        if let RunEvent::Exit = event {
            // لا نترك صدفة ولا برنامجاً يتيماً بعد إغلاق المحرر
            app_handle.state::<AppState>().terminals.kill_all();
            // إغلاق سليم: لا حاجة لنسخ الاستعادة (ما لم يُحفظ تخلّى عنه المستخدم بنفسه في نافذة الإغلاق)
            recovery::clear_on_exit(app_handle);
            if primary {
                instance::release(&socket);
            }
            crashlog::finish();
        }
    });
}
