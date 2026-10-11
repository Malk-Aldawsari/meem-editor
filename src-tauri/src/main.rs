// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod compiler;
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
    window.close().map_err(|e| format!("تعذّر إغلاق النافذة: {e}"))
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

static WEBKIT_ENV_SET_BY_US: AtomicBool = AtomicBool::new(false);

/// هل ضبط المحرر WEBKIT_DISABLE_COMPOSITING_MODE لنفسه (فلا يُورَّث للصدفة)؟
pub fn webkit_env_is_ours() -> bool {
    WEBKIT_ENV_SET_BY_US.load(Ordering::SeqCst)
}

/// هل يضبط المحرر WEBKIT_DISABLE_COMPOSITING_MODE=1؟ نعم في لينكس ما لم يحدده المستخدم بنفسه (أي قيمة) أو
/// يطلب إبقاء التركيب المسرَّع بـ MEEM_WEBKIT_COMPOSITING=1.
pub fn should_disable_compositing(linux: bool, existing: Option<&str>, keep: Option<&str>) -> bool {
    linux && existing.is_none() && !matches!(keep.map(str::trim), Some("1" | "true" | "yes" | "on"))
}

/// WebKitGTK على بعض أجهزة لينكس (تعريفات رسوميات معيّنة) يعرض نافذة فارغة أو يتعطل في وضع التركيب المسرَّع.
/// المتغير يجب أن يُضبط قبل إنشاء أي نافذة، فيُضبط هنا أول main، ولا يحتاجه المستخدم في أمر التشغيل.
fn prepare_webkit() {
    let existing = std::env::var("WEBKIT_DISABLE_COMPOSITING_MODE").ok();
    let keep = std::env::var("MEEM_WEBKIT_COMPOSITING").ok();
    if should_disable_compositing(cfg!(target_os = "linux"), existing.as_deref(), keep.as_deref()) {
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        WEBKIT_ENV_SET_BY_US.store(true, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::should_disable_compositing;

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

fn main() {
    prepare_webkit();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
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
            language::available_modules,
            terminal::term_open,
            terminal::term_write,
            terminal::term_has_compiler,
            terminal::term_resize,
            terminal::term_scroll,
            terminal::term_search,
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
            set_dirty,
            confirm_close,
            e2e_report,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            // لا نترك صدفة ولا برنامجاً يتيماً بعد إغلاق المحرر
            app_handle.state::<AppState>().terminals.kill_all();
        }
    });
}
