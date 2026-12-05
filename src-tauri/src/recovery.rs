//! استعادة العمل غير المحفوظ: الواجهة تنسخ كل ملف معدّل لم يُحفظ دورياً (ونحو كل 10 ثوانٍ، وعند فقدان التركيز) إلى
//! مجلد استعادة في بيانات المحرر المحلية (‎~/.local/share/meem-editor/recovery‎، أو ‎$MCE_DATA_DIR/recovery‎). عند
//! البدء التالي بعد إغلاق غير متوقع تعرض الواجهة كل نسخة لتُستعاد أو تُتجاهل. تُحذف النسخة بعد حفظ الملف، ويُفرَّغ
//! المجلد كله عند الإغلاق السليم.
//!
//! النسخة ملف JSON واحد لكل (مشروع، ملف): المسار الكامل للمشروع، واسم الملف فيه، والمحتوى، و«الإدخال الجاهز» (ملف
//! ‎.in‎) إن عُدّل ولم يُحفظ، ووقت النسخ. اسم ملفها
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
    /// «الإدخال الجاهز» المعدّل غير المحفوظ (null: لم يتغيّر عمّا في ملف ‎.in‎). نسخ أقدم بلا هذا الحقل تُقرأ كذلك.
    #[serde(default)]
    pub input: Option<String>,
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
    /// في النسخة «إدخال جاهز» غير محفوظ.
    pub has_input: bool,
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

pub fn save(dir: &Path, project: &str, name: &str, content: &str, input: Option<&str>) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let copy = Copy {
        project: project.into(), name: name.into(), content: content.into(), input: input.map(Into::into), saved_at: secs,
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
    Ok(crate::crashlog::data_dir_for(app).ok_or("no data folder")?.join("recovery"))
}

fn project(state: &State<AppState>) -> Result<String, String> {
    Ok(state.settings.lock().unwrap().project_path()?.to_string_lossy().to_string())
}

/// نسخة لملف معدّل غير محفوظ (من المؤقت الدوري أو عند فقدان التركيز).
#[tauri::command]
pub fn recovery_save(
    app: AppHandle,
    state: State<AppState>,
    name: String,
    content: String,
    input: Option<String>,
) -> Result<(), String> {
    crate::files::validate_name(&name)?;
    save(&recovery_dir(&app)?, &project(&state)?, &name, &content, input.as_deref())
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
        .map(|c| Entry {
            exists: root.join(&c.name).is_file(),
            bytes: c.content.len(),
            has_input: c.input.is_some(),
            saved_at_text: c.saved_at_text,
            name: c.name,
        })
        .collect())
}

/// ما يُستعاد في المحرر: المحتوى، و«الإدخال الجاهز» إن نُسخ.
#[derive(Serialize)]
pub struct Restored {
    pub content: String,
    pub input: Option<String>,
}

#[tauri::command]
pub fn recovery_read(app: AppHandle, state: State<AppState>, name: String) -> Result<Restored, String> {
    read(&recovery_dir(&app)?, &project(&state)?, &name)
        .map(|c| Restored { content: c.content, input: c.input })
        .ok_or_else(|| format!("no copy of {name}"))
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
        save(&dir, p1, "مجلد فرعي/ملف عربي.me", "اطبع(\"سلام\")\n", Some("أحمد\n٣\n")).unwrap();
        save(&dir, p1, "ا.me", "١", None).unwrap();
        save(&dir, p2, "ا.me", "٢", None).unwrap();
        let names: Vec<String> = list(&dir, p1).into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["ا.me", "مجلد فرعي/ملف عربي.me"]);
        let arabic = read(&dir, p1, "مجلد فرعي/ملف عربي.me").unwrap();
        assert_eq!(arabic.content, "اطبع(\"سلام\")\n");
        assert_eq!(arabic.input.as_deref(), Some("أحمد\n٣\n"), "الإدخال الجاهز يُنسخ معه");
        assert_eq!(read(&dir, p1, "ا.me").unwrap().input, None);
        assert_eq!(read(&dir, p2, "ا.me").unwrap().content, "٢", "مشروعان باسم ملف واحد لا يتداخلان");
        // نسخة أحدث تحل محل الأقدم
        save(&dir, p1, "ا.me", "١ معدّل", None).unwrap();
        assert_eq!(read(&dir, p1, "ا.me").unwrap().content, "١ معدّل");
        assert_eq!(list(&dir, p1).len(), 2);
        drop_copy(&dir, p1, "ا.me");
        assert!(read(&dir, p1, "ا.me").is_none() && read(&dir, p2, "ا.me").is_some());
        clear(&dir);
        assert!(list(&dir, p1).is_empty() && list(&dir, p2).is_empty());
        assert!(fs::read_dir(&dir).unwrap().next().is_none(), "لا ملف مؤقت يبقى");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_large_file_is_copied_whole() {
        let dir = temp("large");
        let big: String = "س = 1 # تعليق طويل بالعربية\n".repeat(200_000); // نحو 6 ميغابايت
        save(&dir, "/مشروع", "كبير.me", &big, None).unwrap();
        let back = read(&dir, "/مشروع", "كبير.me").unwrap();
        assert_eq!(back.content.len(), big.len());
        assert!(back.content == big);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn copies_written_before_the_input_field_still_read() {
        let dir = temp("old");
        fs::create_dir_all(&dir).unwrap();
        let old = r#"{"project":"/م","name":"ا.me","content":"١","saved_at":1,"saved_at_text":"1970-01-01T00:00:01Z"}"#;
        fs::write(dir.join(key("/م", "ا.me")), old).unwrap();
        let copy = read(&dir, "/م", "ا.me").unwrap();
        assert_eq!((copy.content.as_str(), copy.input), ("١", None));
        let _ = fs::remove_dir_all(dir);
    }
}
