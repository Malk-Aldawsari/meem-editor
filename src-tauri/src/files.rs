//! قراءة ملفات المشروع وحفظها، مع منع الكتابة فوق تعديل خارجي بصمت.

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::AppState;

pub const SOURCE_EXT: &str = ".م";
const INPUT_EXT: &str = ".in";

/// اسم ملف مصدر صالح داخل مجلد المشروع: مسار نسبي بفواصل '/' (ادوات/نصوص.م) بلا ".." ولا مسار
/// مطلق، لا يبدأ جزء منه بـ '-' (كي لا يُفهم خياراً لسطر الأوامر) ولا بـ '.'، وبالامتداد ".م".
pub fn validate_name(name: &str) -> Result<(), String> {
    let stem = name.strip_suffix(SOURCE_EXT).ok_or("اسم الملف يجب أن ينتهي بالامتداد .م")?;
    if stem.rsplit('/').next().unwrap_or("").trim().is_empty() {
        return Err("اكتب اسماً للملف قبل الامتداد .م".into());
    }
    if name.contains('\\') || name.contains("..") || name.starts_with('/') {
        return Err("اسم الملف مسار نسبي داخل المشروع: بلا '\\' ولا '..' ولا '/' في أوله".into());
    }
    for part in name.split('/') {
        if part.trim().is_empty() {
            return Err("في اسم الملف مجلد بلا اسم ('//')".into());
        }
        if part.starts_with('-') || part.starts_with('.') {
            return Err("اسم الملف أو المجلد لا يجوز أن يبدأ بـ '-' أو '.'".into());
        }
    }
    if name.chars().any(|c| c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err("اسم الملف يحتوي رمزاً غير مسموح".into());
    }
    Ok(())
}

/// مجلدات لا يُبحث فيها عن مصادر: المخفية، ومجلدات الأدوات، وحزم بايثون (ومنها المجمّع واختباراته).
fn skipped_dir(path: &std::path::Path, name: &str) -> bool {
    name.starts_with('.')
        || matches!(name, "node_modules" | "target" | "__pycache__" | "dist")
        || path.join("__init__.py").is_file()
}

const MAX_DEPTH: usize = 6;
const MAX_SOURCES: usize = 3000;

/// ملفات .م في المشروع ومجلداته الفرعية، بأسمائها النسبية (فاصلها '/')، مرتبة.
pub fn project_sources(project: &std::path::Path) -> Vec<String> {
    fn walk(dir: &std::path::Path, prefix: &str, depth: usize, out: &mut Vec<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            if out.len() >= MAX_SOURCES {
                return;
            }
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            let relative = format!("{prefix}{name}");
            if path.is_dir() {
                if depth < MAX_DEPTH && !skipped_dir(&path, &name) {
                    walk(&path, &format!("{relative}/"), depth + 1, out);
                }
            } else if path.is_file() && validate_name(&relative).is_ok() {
                out.push(relative);
            }
        }
    }
    let mut out = Vec::new();
    walk(project, "", 0, &mut out);
    out.sort();
    out
}

pub fn source_path(state: &State<AppState>, name: &str) -> Result<PathBuf, String> {
    validate_name(name)?;
    Ok(state.settings.lock().unwrap().project_path()?.join(name))
}

/// أي ملف نصي داخل المشروع (يُفتح من شجرة الملفات): مساره يُحلّ داخل الجذر، بلا خروج منه ولو برابط رمزي.
fn project_file(state: &State<AppState>, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() {
        return Err("لا اسم ملف".into());
    }
    crate::tree::resolve(&state.settings.lock().unwrap().project_path()?, name, true)
}

/// أكبر ملف يُفتح في المحرر.
const MAX_OPEN_BYTES: u64 = 8 * 1024 * 1024;

fn input_path(source: &PathBuf, name: &str) -> PathBuf {
    let base = name.rsplit('/').next().unwrap_or(name);
    let stem = base.strip_suffix(SOURCE_EXT).unwrap_or(base);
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

/// ملفات .م في مجلد المشروع ومجلداته الفرعية (الأسماء فقط؛ المحتوى يُقرأ عند الفتح).
/// ملفات الجذر أولاً ثم ما في المجلدات.
#[tauri::command(async)]
pub fn list_files(state: State<AppState>) -> Result<Vec<FileEntry>, String> {
    let dir = state.settings.lock().unwrap().project_path()?;
    if fs::read_dir(&dir).is_err() {
        return Err("فشل قراءة مجلد المشروع".into());
    }
    let mut entries: Vec<FileEntry> = project_sources(&dir)
        .into_iter()
        .map(|name| {
            let path = dir.join(&name);
            FileEntry { has_input: input_path(&path, &name).is_file(), name }
        })
        .collect();
    entries.sort_by(|a, b| (a.name.contains('/'), &a.name).cmp(&(b.name.contains('/'), &b.name)));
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
    let path = project_file(&state, &name)?;
    if fs::metadata(&path).map(|m| m.len() > MAX_OPEN_BYTES).unwrap_or(false) {
        return Err(format!("الملف '{name}' أكبر من أن يُفتح في المحرر"));
    }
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
    let path = project_file(&state, &name)?;
    if !path.exists() {
        // ملف يُنشأ بهذا الحفظ: اسمه يخضع لقواعد أسماء العناصر الجديدة
        crate::tree::check_entry_name(name.rsplit('/').next().unwrap_or(&name))?;
    }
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
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("تعذّر إنشاء مجلد '{name}': {e}"))?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_nested_relative_names_only() {
        for good in ["س.م", "ادوات/نصوص.م", "مكتبات/عميق/مشتركة.م", "اسم فيه فراغ (1).م"] {
            assert!(validate_name(good).is_ok(), "{good}");
        }
        for bad in [
            "س.txt", ".م", "ادوات/.م", "/مطلق.م", "../خارج.م", "ا/../ب.م", "ا//ب.م", "ا\\ب.م", "-خيار.م",
            "ادوات/-خيار.م", ".مخفي/س.م", "س:ص.م", "سطر\nجديد.م",
        ] {
            assert!(validate_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn input_file_sits_next_to_its_source() {
        let source = PathBuf::from("/مشروع/ادوات/قياس.م");
        assert_eq!(input_path(&source, "ادوات/قياس.م"), PathBuf::from("/مشروع/ادوات/قياس.in"));
        assert_eq!(input_path(&PathBuf::from("/مشروع/س.م"), "س.م"), PathBuf::from("/مشروع/س.in"));
    }

    #[test]
    fn lists_sources_recursively_skipping_tool_and_package_dirs() {
        let dir = std::env::temp_dir().join(format!("mce-files-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for sub in ["ادوات", "مكتبات", ".مخفي", "node_modules", "حزمة/داخل"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
        }
        fs::write(dir.join("حزمة/__init__.py"), "").unwrap();
        for file in ["ب.م", "ا.م", "ادوات/قياس.م", "مكتبات/مشتركة.م", ".مخفي/س.م", "node_modules/س.م", "حزمة/داخل/س.م", "نص.txt"] {
            fs::write(dir.join(file), "").unwrap();
        }
        assert_eq!(project_sources(&dir), ["ا.م", "ادوات/قياس.م", "ب.م", "مكتبات/مشتركة.م"]);
        let _ = fs::remove_dir_all(dir);
    }
}
