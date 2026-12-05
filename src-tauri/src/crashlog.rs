//! التقاط الأعطال محلياً بلا شبكة ولا إرسال: سجل في ‎~/.local/share/meem-editor/logs‎ (أو ‎$MCE_DATA_DIR/logs‎ للاختبارات)
//! يكتب فيه ملتقط panic في Rust ومعالج الأخطاء العام في الواجهة، بدوران وحدّ حجم. وعلامة «يعمل» تُنشأ عند البدء
//! وتُحذف عند الإغلاق السليم: إن وُجدت عند البدء فالتشغيل السابق انتهى على نحو غير متوقع (panic، أو قتل، أو انقطاع).
//!
//! لا بيانات شخصية في السجل: رسالة العطل وموضعه في كود المحرر فقط، لا محتوى ملفات المستخدم ولا مسارات مشروعه.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Manager};

/// اسم ملف السجل، وحدّ حجمه قبل الدوران، وعدد النسخ القديمة المحفوظة (‎.1‎ و‎.2‎).
pub const LOG_NAME: &str = "meem-editor.log";
pub const MAX_LOG_BYTES: u64 = 512 * 1024;
pub const KEEP_OLD: usize = 2;
/// علامة التشغيل الجاري.
const RUNNING: &str = "running";
/// أقصى طول لرسالة واحدة في السجل (رسالة من الواجهة قد تكون طويلة).
const MAX_ENTRY: usize = 4000;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static WRITE: Mutex<()> = Mutex::new(());

/// مجلد بيانات المحرر المحلية: MCE_DATA_DIR إن حُدّد (الاختبارات)، وإلا ‎<مجلد البيانات المحلية>/meem-editor‎. فيه
/// السجل (logs) ونسخ الاستعادة (recovery).
pub fn data_dir_for(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("MCE_DATA_DIR") {
        if !dir.is_empty() {
            return Some(PathBuf::from(dir));
        }
    }
    Some(app.path().local_data_dir().ok()?.join(crate::settings::CONFIG_DIR_NAME))
}

/// مجلد السجل.
pub fn log_dir_for(app: &AppHandle) -> Option<PathBuf> {
    Some(data_dir_for(app)?.join("logs"))
}

/// تاريخ ووقت UTC بصيغة ISO من ثواني يونكس (بلا مكتبة: خوارزمية الأيام المدنية).
pub fn iso_time(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn now() -> String {
    iso_time(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0))
}

/// يدوّر السجل إن تجاوز الحد: ‎log → log.1 → log.2‎ (ويُحذف الأقدم).
pub fn rotate(dir: &Path) {
    let log = dir.join(LOG_NAME);
    if fs::metadata(&log).map(|m| m.len() < MAX_LOG_BYTES).unwrap_or(true) {
        return;
    }
    for i in (1..KEEP_OLD).rev() {
        let _ = fs::rename(dir.join(format!("{LOG_NAME}.{i}")), dir.join(format!("{LOG_NAME}.{}", i + 1)));
    }
    let _ = fs::rename(&log, dir.join(format!("{LOG_NAME}.1")));
}

/// يكتب سطراً (أو أسطراً) في السجل بمجلد معيّن.
pub fn append(dir: &Path, level: &str, source: &str, message: &str) {
    let _guard = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    rotate(dir);
    let mut text: String = message.chars().take(MAX_ENTRY).collect();
    if message.chars().count() > MAX_ENTRY {
        text.push_str(" …");
    }
    let line = format!("{} [{level}] [{source}] {}\n", now(), text.replace('\n', "\n    "));
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(dir.join(LOG_NAME)) {
        let _ = file.write_all(line.as_bytes());
    }
}

/// يكتب في سجل المحرر (إن هُيّئ).
pub fn log(level: &str, source: &str, message: &str) {
    if let Some(dir) = LOG_DIR.get() {
        append(dir, level, source, message);
    }
}

/// نص panic: رسالته وموضعه في كود المحرر (ملف المصدر وسطره)، والخيط.
pub fn describe_panic(info: &std::panic::PanicHookInfo) -> String {
    let payload = info
        .payload()
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| info.payload().downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "(no message)".into());
    let place = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_default();
    let thread = std::thread::current().name().unwrap_or("unnamed").to_string();
    format!("panic in thread \"{thread}\" at {place}: {payload}")
}

/// ما وُجد عند البدء: هل انتهى التشغيل السابق على نحو غير متوقع؟
#[derive(Clone, Debug, Default, Serialize)]
pub struct StartState {
    pub unexpected: bool,
    /// وقت بدء التشغيل الذي لم ينتهِ سليماً (من علامته).
    pub previous_start: String,
    pub log_dir: String,
}

/// يفحص علامة التشغيل السابق ثم يضع علامة هذا التشغيل.
pub fn begin(dir: &Path) -> StartState {
    let marker = dir.join(RUNNING);
    let previous = fs::read_to_string(&marker).ok();
    let _ = fs::create_dir_all(dir);
    let _ = fs::write(&marker, format!("{} {}\n", now(), std::process::id()));
    if let Some(text) = &previous {
        append(dir, "error", "start", &format!("the previous session (started {}) ended unexpectedly", text.trim()));
    }
    StartState {
        unexpected: previous.is_some(),
        previous_start: previous.map(|t| t.split_whitespace().next().unwrap_or("").to_string()).unwrap_or_default(),
        log_dir: dir.to_string_lossy().to_string(),
    }
}

/// الإغلاق السليم: تُحذف العلامة.
pub fn end(dir: &Path) {
    let _ = fs::remove_file(dir.join(RUNNING));
}

/// الإغلاق السليم للمحرر (RunEvent::Exit).
pub fn finish() {
    if let Some(dir) = LOG_DIR.get() {
        append(dir, "info", "close", "clean close");
        end(dir);
    }
}

/// يهيئ السجل ويضع ملتقط panic. يُستدعى في setup قبل أي شيء آخر.
pub fn install(app: &AppHandle) -> StartState {
    let Some(dir) = log_dir_for(app) else { return StartState::default() };
    let _ = LOG_DIR.set(dir.clone());
    let state = begin(&dir);
    append(&dir, "info", "start", &format!("Meem Editor {} (pid {})", env!("CARGO_PKG_VERSION"), std::process::id()));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log("crash", "Rust", &describe_panic(info));
        previous(info);
    }));
    state
}

pub struct CrashState(pub Mutex<StartState>);

/// للواجهة عند البدء: هل أُغلق المحرر على نحو غير متوقع؟ ومسار مجلد السجل. قراءة بلا تصفير: الواجهة تسأل مرة عند
/// بدئها (ووضع التطوير في React يشغّل تأثير البدء مرتين، فلا يصح أن يأخذ الأول الجواب ويمحوه).
#[tauri::command]
pub fn crash_status(state: tauri::State<CrashState>) -> StartState {
    state.0.lock().unwrap().clone()
}

/// خطأ من الواجهة (window.onerror و unhandledrejection): نصه ومكانه في كود الواجهة، بلا محتوى ملفات.
#[tauri::command]
pub fn log_frontend_error(message: String, source: Option<String>, stack: Option<String>) {
    let mut text = message;
    if let Some(src) = source.filter(|s| !s.is_empty()) {
        text.push_str(&format!(" ({src})"));
    }
    if let Some(stack) = stack.filter(|s| !s.is_empty()) {
        text.push_str(&format!("\n{stack}"));
    }
    log("crash", "interface", &text);
}

/// آخر أسطر السجل (لاختبار ما كُتب، ولعرضه إن لزم).
#[tauri::command]
pub fn crash_log_tail(lines: Option<usize>) -> Vec<String> {
    let Some(dir) = LOG_DIR.get() else { return Vec::new() };
    let text = fs::read_to_string(dir.join(LOG_NAME)).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    let n = lines.unwrap_or(40).min(all.len());
    all[all.len() - n..].iter().map(|s| s.to_string()).collect()
}

/// يفتح مجلد السجل في مدير ملفات النظام (بنقر المستخدم). MCE_OPEN_LOG (للاختبارات): يكتب المطلوب فيه بدل الفتح.
#[tauri::command]
pub fn open_log_dir() -> Result<String, String> {
    let dir = LOG_DIR.get().ok_or("no log folder")?.to_string_lossy().to_string();
    crate::open_external(&dir, false)?;
    Ok(dir)
}

/// للاختبار وحده (MEEM_ALLOW_TEST_CRASH=1): panic مقصود، أو إنهاء العملية فجأة (كما يفعل قاتل الذاكرة).
#[tauri::command]
pub fn debug_crash(kind: String) -> Result<(), String> {
    if std::env::var("MEEM_ALLOW_TEST_CRASH").as_deref() != Ok("1") {
        return Err("not available".into());
    }
    match kind.as_str() {
        "panic" => panic!("deliberate crash for testing"),
        "thread-panic" => {
            let _ = std::thread::Builder::new().name("test".into()).spawn(|| panic!("deliberate crash in a thread")).map(|h| h.join());
            Ok(())
        }
        "abort" => std::process::abort(),
        _ => Err(format!("unknown kind: {kind}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-crash-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn iso_time_is_correct() {
        assert_eq!(iso_time(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_time(1_792_886_400), "2026-10-25T00:00:00Z");
        assert_eq!(iso_time(951_782_400 + 3_661), "2000-02-29T01:01:01Z");
    }

    #[test]
    fn marker_detects_an_unexpected_end_and_a_clean_end_clears_it() {
        let dir = temp("marker");
        let first = begin(&dir);
        assert!(!first.unexpected, "أول تشغيل");
        // لم يُستدعَ end: كأن العملية قُتلت
        let second = begin(&dir);
        assert!(second.unexpected && !second.previous_start.is_empty());
        assert!(fs::read_to_string(dir.join(LOG_NAME)).unwrap().contains("ended unexpectedly"));
        end(&dir);
        assert!(!begin(&dir).unexpected, "بعد إغلاق سليم");
        end(&dir);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_log_rotates_and_keeps_a_bounded_size() {
        let dir = temp("rotate");
        let line = "س".repeat(1000);
        for _ in 0..800 {
            append(&dir, "معلومة", "اختبار", &line);
        }
        let size = |name: &str| fs::metadata(dir.join(name)).map(|m| m.len()).unwrap_or(0);
        assert!(size(LOG_NAME) <= MAX_LOG_BYTES + 4096, "{}", size(LOG_NAME));
        assert!(size(&format!("{LOG_NAME}.1")) > 0 && size(&format!("{LOG_NAME}.2")) > 0);
        assert_eq!(size(&format!("{LOG_NAME}.3")), 0, "لا يُحفظ أكثر من {KEEP_OLD}");
        // رسالة طويلة جداً تُقتطع
        append(&dir, "عطل", "اختبار", &"x".repeat(MAX_ENTRY * 3));
        let last = fs::read_to_string(dir.join(LOG_NAME)).unwrap();
        assert!(last.lines().last().unwrap().len() < MAX_ENTRY + 200);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_deliberate_panic_is_written_with_its_place() {
        let dir = temp("panic");
        let target = dir.clone();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| append(&target, "crash", "Rust", &describe_panic(info))));
        let result = std::thread::Builder::new().name("عامل".into()).spawn(|| panic!("عطل مقصود")).unwrap().join();
        std::panic::set_hook(previous);
        assert!(result.is_err());
        let text = fs::read_to_string(dir.join(LOG_NAME)).unwrap();
        assert!(text.contains("[crash] [Rust] panic in thread \"عامل\" at ") && text.contains("crashlog.rs") && text.contains("عطل مقصود"), "{text}");
        let _ = fs::remove_dir_all(dir);
    }
}
