//! سجل تصحيح اختياري لإدخال الطرفية (لتتبّع حرف يصل الصدفة دون أن يكتبه أحد): يُفعَّل بالمتغير MEEM_DEBUG_INPUT.
//! قيمته مسار الملف، أو 1 ليُكتب في المجلد المؤقت (meem-input-debug.log). يُحفظ آخر 100 حدث: أحداث لوحة المفاتيح
//! والإدخال والتركيب واللصق في عارض الطرفية كما تبلّغها الواجهة، وكل ما كُتب إلى الـ PTY (ومنه أمر زر التشغيل).
//! بلا المتغير لا يُسجَّل شيء ولا يُكتب ملف.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::State;

use crate::AppState;

pub const KEEP: usize = 100;

pub struct InputDebug {
    path: Option<PathBuf>,
    events: Mutex<(u64, VecDeque<String>)>,
}

/// مسار ملف السجل من قيمة المتغير، أو None إن كان معطّلاً.
pub fn log_path(value: Option<String>, temp: PathBuf) -> Option<PathBuf> {
    let value = value?.trim().to_string();
    match value.to_lowercase().as_str() {
        "" | "0" | "false" | "no" | "off" => None,
        "1" | "true" | "yes" | "on" => Some(temp.join("meem-input-debug.log")),
        _ => Some(PathBuf::from(value)),
    }
}

impl InputDebug {
    pub fn from_env() -> InputDebug {
        InputDebug::new(log_path(std::env::var("MEEM_DEBUG_INPUT").ok(), std::env::temp_dir()))
    }

    pub fn new(path: Option<PathBuf>) -> InputDebug {
        InputDebug { path, events: Mutex::new((0, VecDeque::new())) }
    }

    pub fn path(&self) -> Option<&PathBuf> {
        self.path.as_ref()
    }

    /// يضيف حدثاً ويعيد كتابة الملف بآخر KEEP حدثاً (الملف صغير دائماً).
    pub fn push(&self, line: &str) {
        let Some(path) = &self.path else { return };
        let mut guard = self.events.lock().unwrap();
        guard.0 += 1;
        let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
        let entry = format!("#{} t={millis} {line}", guard.0);
        guard.1.push_back(entry);
        while guard.1.len() > KEEP {
            guard.1.pop_front();
        }
        let text: String = guard.1.iter().map(|l| format!("{l}\n")).collect();
        let _ = std::fs::write(path, text);
    }
}

pub fn record(state: &State<AppState>, line: &str) {
    state.input_debug.push(line);
}

/// مسار ملف السجل إن كان التسجيل مفعّلاً (الواجهة لا تبلّغ بالأحداث إلا حينها).
#[tauri::command]
pub fn debug_input_file(state: State<AppState>) -> Option<String> {
    state.input_debug.path().map(|p| p.to_string_lossy().to_string())
}

/// أحداث من عارض الطرفية (keydown, input, composition*, paste, run-button).
#[tauri::command]
pub fn debug_input_events(state: State<AppState>, lines: Vec<String>) {
    for line in lines {
        state.input_debug.push(&line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_without_the_variable_and_keeps_the_last_hundred() {
        let temp = std::env::temp_dir();
        assert_eq!(log_path(None, temp.clone()), None);
        for off in ["", "0", "false", " no "] {
            assert_eq!(log_path(Some(off.into()), temp.clone()), None, "{off:?}");
        }
        assert_eq!(log_path(Some("1".into()), temp.clone()), Some(temp.join("meem-input-debug.log")));
        assert_eq!(log_path(Some("/مسار/سجل.log".into()), temp.clone()), Some(PathBuf::from("/مسار/سجل.log")));
        // معطّل: لا ملف
        InputDebug::new(None).push("keydown key=ل");
        let file = temp.join(format!("mce-input-debug-test-{}.log", std::process::id()));
        let _ = std::fs::remove_file(&file);
        let log = InputDebug::new(Some(file.clone()));
        for i in 1..=130 {
            log.push(&format!("input data={i}"));
        }
        let text = std::fs::read_to_string(&file).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), KEEP);
        assert!(lines[0].starts_with("#31 ") && lines[0].ends_with("input data=31"), "{}", lines[0]);
        assert!(lines[99].starts_with("#130 ") && lines[99].ends_with("input data=130"));
        let _ = std::fs::remove_file(file);
    }
}
