//! قراءة ملفات المشروع وحفظها، مع منع الكتابة فوق تعديل خارجي بصمت.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::AppState;

pub const SOURCE_EXT: &str = ".م";
const INPUT_EXT: &str = ".in";

/// اسم ملف مصدر صالح داخل مجلد المشروع: بلا مسارات ولا ".." ولا بداية بـ '-' (كي لا يُفهم
/// خياراً لسطر الأوامر) وبالامتداد ".م".
pub fn validate_name(name: &str) -> Result<(), String> {
    let stem = name.strip_suffix(SOURCE_EXT).ok_or("اسم الملف يجب أن ينتهي بالامتداد .م")?;
    if stem.trim().is_empty() {
        return Err("اكتب اسماً للملف قبل الامتداد .م".into());
    }
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("اسم الملف لا يجوز أن يحتوي مساراً ('/' أو '\\') ولا '..'".into());
    }
    if name.starts_with('-') || name.starts_with('.') {
        return Err("اسم الملف لا يجوز أن يبدأ بـ '-' أو '.'".into());
    }
    if name.chars().any(|c| c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err("اسم الملف يحتوي رمزاً غير مسموح".into());
    }
    Ok(())
}

pub fn source_path(state: &State<AppState>, name: &str) -> Result<PathBuf, String> {
    validate_name(name)?;
    Ok(state.settings.lock().unwrap().project_path()?.join(name))
}

fn input_path(source: &PathBuf, name: &str) -> PathBuf {
    let stem = name.strip_suffix(SOURCE_EXT).unwrap_or(name);
    source.with_file_name(format!("{stem}{INPUT_EXT}"))
}

/// بصمة المحتوى (FNV-1a 64 بت): تُقارن بما على القرص قبل كل كتابة.
pub fn fingerprint(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

#[derive(Serialize)]
pub struct FileEntry {
    pub name: String,
    /// هل يوجد بجانبه ملف إدخال محفوظ (اسم.in)؟
    pub has_input: bool,
}

/// ملفات .م في مجلد المشروع مرتبة أبجدياً (الأسماء فقط؛ المحتوى يُقرأ عند الفتح).
#[tauri::command(async)]
pub fn list_files(state: State<AppState>) -> Result<Vec<FileEntry>, String> {
    let dir = state.settings.lock().unwrap().project_path()?;
    let mut entries = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| format!("فشل قراءة المجلد: {e}"))?.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
        if path.is_file() && validate_name(&name).is_ok() {
            let has_input = input_path(&path, &name).is_file();
            entries.push(FileEntry { name, has_input });
        }
    }
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

#[derive(Serialize)]
pub struct LoadedFile {
    pub content: String,
    pub stamp: String,
    /// محتوى ملف الإدخال المحفوظ (اسم.in) إن وُجد.
    pub input: Option<String>,
}

#[tauri::command(async)]
pub fn read_file(state: State<AppState>, name: String) -> Result<LoadedFile, String> {
    let path = source_path(&state, &name)?;
    let bytes = fs::read(&path).map_err(|e| format!("تعذّرت قراءة '{name}': {e}"))?;
    let content = String::from_utf8(bytes.clone())
        .map_err(|_| format!("الملف '{name}' ليس نصاً بترميز UTF-8"))?;
    let input = fs::read_to_string(input_path(&path, &name)).ok();
    Ok(LoadedFile { content, stamp: fingerprint(&bytes), input })
}

#[derive(Serialize)]
pub struct SaveResult {
    /// "saved" | "conflict" (تغيّر الملف على القرص منذ آخر تحميل/حفظ) | "exists" (ملف جديد باسم موجود)
    pub status: &'static str,
    pub stamp: String,
}

/// يحفظ الملف إن كان ما على القرص هو ما تعرفه الواجهة (expected_stamp)؛ وإلا يرجع "conflict"
/// دون كتابة. الملف الجديد يُمرَّر بلا بصمة ويرجع "exists" إن وُجد ملف بالاسم نفسه.
/// force = true بعد موافقة المستخدم الصريحة على الاستبدال.
#[tauri::command(async)]
pub fn save_file(
    state: State<AppState>,
    name: String,
    content: String,
    expected_stamp: Option<String>,
    force: bool,
) -> Result<SaveResult, String> {
    let path = source_path(&state, &name)?;
    let new_stamp = fingerprint(content.as_bytes());

    if let Ok(on_disk) = fs::read(&path) {
        let disk_stamp = fingerprint(&on_disk);
        if disk_stamp == new_stamp {
            return Ok(SaveResult { status: "saved", stamp: new_stamp }); // لا شيء يُكتب
        }
        if !force {
            match &expected_stamp {
                None => return Ok(SaveResult { status: "exists", stamp: disk_stamp }),
                Some(expected) if *expected != disk_stamp => {
                    return Ok(SaveResult { status: "conflict", stamp: disk_stamp })
                }
                _ => {}
            }
        }
    }
    fs::write(&path, content.as_bytes()).map_err(|e| format!("فشل حفظ '{name}': {e}"))?;
    Ok(SaveResult { status: "saved", stamp: new_stamp })
}

/// يحفظ «الإدخال الجاهز» في اسم.in بجانب الملف (ما يُمرَّر للبرنامج كما في: < اسم.in).
#[tauri::command(async)]
pub fn save_input(state: State<AppState>, name: String, content: String) -> Result<(), String> {
    let source = source_path(&state, &name)?;
    fs::write(input_path(&source, &name), content).map_err(|e| format!("فشل حفظ ملف الإدخال: {e}"))
}
