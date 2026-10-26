//! استعادة العمل غير المحفوظ: الواجهة تنسخ كل ملف معدّل لم يُحفظ دورياً (ونحو كل 10 ثوانٍ، وعند فقدان التركيز) إلى
//! مجلد استعادة في بيانات المحرر المحلية (‎~/.local/share/meem-editor/recovery‎، أو ‎$MCE_DATA_DIR/recovery‎). عند
//! البدء التالي بعد إغلاق غير متوقع تعرض الواجهة كل نسخة لتُستعاد أو تُتجاهل. تُحذف النسخة بعد حفظ الملف، ويُفرَّغ
//! المجلد كله عند الإغلاق السليم.
//!
//! النسخة ملف JSON واحد لكل (مشروع، ملف): المسار الكامل للمشروع، واسم الملف فيه، والمحتوى، ووقت النسخ. اسم ملفها
//! تجزئة للزوج (لا يقبل نظام الملفات كل الأسماء العربية والمسارات المتداخلة اسمَ ملف واحداً).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::AppState;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Copy {
    pub project: String,
    pub name: String,
    pub content: String,
    /// ثواني يونكس، ونصها.
    pub saved_at: u64,
    pub saved_at_text: String,
}

/// ما تعرضه الواجهة عن نسخة (بلا محتواها).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    pub name: String,
    pub saved_at_text: String,
    pub bytes: usize,
    /// الملف ما زال على القرص في المشروع.
    pub exists: bool,
}

fn key(project: &str, name: &str) -> String {
    // FNV-1a بـ64 بت: ثابتة بين إصدارات Rust (DefaultHasher ليس كذلك)
    let mut h: u64 = 0xcbf29ce484222325;
    for b in project.bytes().chain([0u8]).chain(name.bytes()) {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}.json")
}

pub fn save(dir: &Path, project: &str, name: &str, content: &str) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let copy = Copy {
        project: project.into(), name: name.into(), content: content.into(), saved_at: secs,
        saved_at_text: crate::crashlog::iso_time(secs),
    };
    let text = serde_json::to_string(&copy).map_err(|e| e.to_string())?;
    // كتابة ذرّية: ملف مؤقت ثم إعادة تسمية، فلا تبقى نسخة مبتورة إن انقطع الجهاز أثناء الكتابة
    let target = dir.join(key(project, name));
    let temp = target.with_extension("tmp");
    fs::write(&temp, text).map_err(|e| e.to_string())?;
    fs::rename(&temp, &target).map_err(|e| e.to_string())
}

pub fn drop_copy(dir: &Path, project: &str, name: &str) {
    let _ = fs::remove_file(dir.join(key(project, name)));
}

pub fn read(dir: &Path, project: &str, name: &str) -> Option<Copy> {
    serde_json::from_str(&fs::read_to_string(dir.join(key(project, name))).ok()?).ok()
}

/// نسخ مشروع واحد، مرتبة بالاسم.
pub fn list(dir: &Path, project: &str) -> Vec<Copy> {
    let mut out: Vec<Copy> = fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
                .filter_map(|e| serde_json::from_str::<Copy>(&fs::read_to_string(e.path()).ok()?).ok())
                .filter(|c| c.project == project)
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// يفرّغ المجلد (الإغلاق السليم).
pub fn clear(dir: &Path) {
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let _ = fs::remove_file(e.path());
        }
    }
}

fn recovery_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::crashlog::data_dir_for(app).ok_or("لا مجلد بيانات")?.join("recovery"))
}

fn project(state: &State<AppState>) -> Result<String, String> {
    Ok(state.settings.lock().unwrap().project_path()?.to_string_lossy().to_string())
}

/// نسخة لملف معدّل غير محفوظ (من المؤقت الدوري أو عند فقدان التركيز).
#[tauri::command]
pub fn recovery_save(app: AppHandle, state: State<AppState>, name: String, content: String) -> Result<(), String> {
    crate::files::validate_name(&name)?;
    save(&recovery_dir(&app)?, &project(&state)?, &name, &content)
}

/// حُفظ الملف أو تُخلّي عن تعديله: لا حاجة لنسخته.
#[tauri::command]
pub fn recovery_drop(app: AppHandle, state: State<AppState>, name: String) -> Result<(), String> {
    drop_copy(&recovery_dir(&app)?, &project(&state)?, &name);
    Ok(())
}

/// نسخ المشروع المفتوح (بلا محتواها)، لتعرضها الواجهة عند البدء.
#[tauri::command]
pub fn recovery_list(app: AppHandle, state: State<AppState>) -> Result<Vec<Entry>, String> {
    let project = project(&state)?;
    let root = PathBuf::from(&project);
    Ok(list(&recovery_dir(&app)?, &project)
        .into_iter()
        .map(|c| Entry { exists: root.join(&c.name).is_file(), bytes: c.content.len(), saved_at_text: c.saved_at_text, name: c.name })
        .collect())
}

/// محتوى نسخة لتُستعاد في المحرر.
#[tauri::command]
pub fn recovery_read(app: AppHandle, state: State<AppState>, name: String) -> Result<String, String> {
    read(&recovery_dir(&app)?, &project(&state)?, &name).map(|c| c.content).ok_or_else(|| format!("لا نسخة لـ {name}"))
}

/// الإغلاق السليم: يُفرَّغ المجلد كله.
pub fn clear_on_exit(app: &AppHandle) {
    if let Ok(dir) = recovery_dir(app) {
        clear(&dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-recovery-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn copies_round_trip_with_arabic_paths_and_are_per_project() {
        let dir = temp("arabic");
        let (p1, p2) = ("/مشاريع/الأول", "/مشاريع/الثاني");
        save(&dir, p1, "مجلد فرعي/ملف عربي.م", "اطبع(\"سلام\")\n").unwrap();
        save(&dir, p1, "ا.م", "١").unwrap();
        save(&dir, p2, "ا.م", "٢").unwrap();
        let names: Vec<String> = list(&dir, p1).into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["ا.م", "مجلد فرعي/ملف عربي.م"]);
        assert_eq!(read(&dir, p1, "مجلد فرعي/ملف عربي.م").unwrap().content, "اطبع(\"سلام\")\n");
        assert_eq!(read(&dir, p2, "ا.م").unwrap().content, "٢", "مشروعان باسم ملف واحد لا يتداخلان");
        // نسخة أحدث تحل محل الأقدم
        save(&dir, p1, "ا.م", "١ معدّل").unwrap();
        assert_eq!(read(&dir, p1, "ا.م").unwrap().content, "١ معدّل");
        assert_eq!(list(&dir, p1).len(), 2);
        drop_copy(&dir, p1, "ا.م");
        assert!(read(&dir, p1, "ا.م").is_none() && read(&dir, p2, "ا.م").is_some());
        clear(&dir);
        assert!(list(&dir, p1).is_empty() && list(&dir, p2).is_empty());
        assert!(fs::read_dir(&dir).unwrap().next().is_none(), "لا ملف مؤقت يبقى");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_large_file_is_copied_whole() {
        let dir = temp("large");
        let big: String = "س = 1 # تعليق طويل بالعربية\n".repeat(200_000); // نحو 6 ميغابايت
        save(&dir, "/مشروع", "كبير.م", &big).unwrap();
        let back = read(&dir, "/مشروع", "كبير.م").unwrap();
        assert_eq!(back.content.len(), big.len());
        assert!(back.content == big);
        let _ = fs::remove_dir_all(dir);
    }
}
