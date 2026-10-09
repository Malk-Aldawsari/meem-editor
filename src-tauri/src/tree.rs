//! شجرة ملفات المشروع: سرد كسول لكل مجلد، إنشاء وإعادة تسمية ونقل ونسخ وحذف إلى سلة المهملات، ومراقبة القرص.
//! كل مسار يأتي من الواجهة نسبي لجذر المشروع (فاصله '/') ويمر بـ `resolve`: لا خروج من الجذر بـ ".." ولا
//! بمسار مطلق ولا عبر رابط رمزي.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::AppState;

/// اسم عنصر واحد (ملف أو مجلد) صالح للإنشاء أو إعادة التسمية.
pub fn check_entry_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("اكتب اسماً".into());
    }
    if name == "." || name == ".." {
        return Err("الاسم '.' و '..' محجوزان".into());
    }
    if name != name.trim() {
        return Err("الاسم لا يبدأ ولا ينتهي بفراغ".into());
    }
    if name.starts_with('-') {
        return Err("الاسم لا يبدأ بـ '-' (كي لا يُفهم خياراً في سطر الأوامر)".into());
    }
    if name.ends_with('.') {
        return Err("الاسم لا ينتهي بنقطة".into());
    }
    if let Some(bad) = name.chars().find(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err(if bad.is_control() { "في الاسم رمز تحكم غير مسموح".into() } else { format!("الرمز '{bad}' غير مسموح في الأسماء") });
    }
    if name.len() > 255 {
        return Err("الاسم أطول من المسموح (255 بايت)".into());
    }
    Ok(())
}

/// مسار نسبي سليم الشكل: أجزاء غير فارغة يفصلها '/'، بلا '.' ولا '..' ولا '\\' ولا رموز تحكم. الفارغ = الجذر.
pub fn check_relative(rel: &str) -> Result<(), String> {
    if rel.is_empty() {
        return Ok(());
    }
    if rel.starts_with('/') || rel.contains('\\') || rel.chars().any(|c| c.is_control()) {
        return Err(format!("مسار غير صالح داخل المشروع: {rel:?}"));
    }
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err(format!("مسار غير صالح داخل المشروع: {rel:?}"));
        }
    }
    Ok(())
}

/// المسار الفعلي لـ rel داخل الجذر. أعمق مجلد موجود في سلسلة آبائه يُحلّ (canonicalize) ويجب أن يبقى
/// داخل الجذر، فلا يُخرج رابط رمزي في الطريق من المشروع. follow: العنصر الأخير نفسه يُتبع إن كان رابطاً
/// (قراءة محتوى أو سرد مجلد) ويجب أن يبقى هدفه داخل الجذر؛ وإلا يُعامل الرابط كعنصر (تسمية، نقل، حذف).
pub fn resolve(root: &Path, rel: &str, follow: bool) -> Result<PathBuf, String> {
    check_relative(rel)?;
    let root = root.canonicalize().map_err(|e| format!("مجلد المشروع غير موجود: {e}"))?;
    if rel.is_empty() {
        return Ok(root);
    }
    let outside = || format!("المسار '{rel}' يخرج من مجلد المشروع (رابط رمزي؟)");
    let parts: Vec<&str> = rel.split('/').collect();
    let (last, parents) = parts.split_last().unwrap();
    let mut base = root.clone();
    let mut missing = false;
    for part in parents {
        base.push(part);
        if !missing {
            match base.canonicalize() {
                Ok(real) if real.starts_with(&root) => base = real,
                Ok(_) => return Err(outside()),
                Err(_) => missing = true,
            }
        }
    }
    let path = base.join(last);
    if follow && !missing {
        if let Ok(real) = path.canonicalize() {
            return if real.starts_with(&root) { Ok(real) } else { Err(outside()) };
        }
    }
    Ok(path)
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}
fn last_name(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}
fn project(state: &State<AppState>) -> Result<PathBuf, String> {
    state.settings.lock().unwrap().project_path()
}

#[derive(Serialize, Debug, PartialEq)]
pub struct TreeEntry {
    pub name: String,
    pub dir: bool,
    /// رابط رمزي (dir تصف هدفه).
    pub link: bool,
}

const MAX_ENTRIES: usize = 50_000;

/// محتويات مجلد واحد (غير مرتبة: الواجهة ترتّب بقواعد اللغة). hidden: هل تُعرض الأسماء البادئة بنقطة.
pub fn list_dir(root: &Path, dir: &str, hidden: bool) -> Result<Vec<TreeEntry>, String> {
    let path = resolve(root, dir, true)?;
    let entries = fs::read_dir(&path).map_err(|e| format!("تعذّرت قراءة المجلد '{dir}': {e}"))?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if !hidden && name.starts_with('.') {
            continue;
        }
        let link = entry.file_type().map(|t| t.is_symlink()).unwrap_or(false);
        let is_dir = if link { fs::metadata(entry.path()).map(|m| m.is_dir()).unwrap_or(false) } else { entry.file_type().map(|t| t.is_dir()).unwrap_or(false) };
        out.push(TreeEntry { name, dir: is_dir, link });
        if out.len() >= MAX_ENTRIES {
            break;
        }
    }
    Ok(out)
}

pub fn create(root: &Path, rel: &str, dir: bool) -> Result<(), String> {
    if rel.is_empty() {
        return Err("اكتب اسماً".into());
    }
    check_entry_name(last_name(rel))?;
    let path = resolve(root, rel, false)?;
    if exists(&path) {
        return Err(format!("يوجد عنصر باسم '{}' في هذا المجلد", last_name(rel)));
    }
    if !path.parent().map(Path::is_dir).unwrap_or(false) {
        return Err("المجلد الأب غير موجود".into());
    }
    if dir {
        fs::create_dir(&path).map_err(|e| format!("تعذّر إنشاء المجلد: {e}"))
    } else {
        fs::OpenOptions::new().write(true).create_new(true).open(&path).map(|_| ()).map_err(|e| format!("تعذّر إنشاء الملف: {e}"))
    }
}

/// إعادة تسمية أو نقل داخل المشروع. لا يُكتب فوق عنصر موجود، ولا يُنقل مجلد إلى داخل نفسه.
pub fn rename(root: &Path, from: &str, to: &str) -> Result<(), String> {
    if from.is_empty() || to.is_empty() {
        return Err("جذر المشروع لا يُنقل ولا يُعاد تسميته".into());
    }
    check_entry_name(last_name(to))?;
    if to == from {
        return Ok(());
    }
    if to.starts_with(&format!("{from}/")) {
        return Err("لا يُنقل مجلد إلى داخل نفسه".into());
    }
    let source = resolve(root, from, false)?;
    let target = resolve(root, to, false)?;
    if !exists(&source) {
        return Err(format!("'{from}' لم يعد موجوداً"));
    }
    if exists(&target) {
        return Err(format!("يوجد عنصر باسم '{}' في المجلد الهدف", last_name(to)));
    }
    if !target.parent().map(Path::is_dir).unwrap_or(false) {
        return Err("المجلد الهدف غير موجود".into());
    }
    fs::rename(&source, &target).map_err(|e| format!("تعذّر النقل: {e}"))
}

/// اسم النسخة رقم n من name: «س - نسخة.م»، «س - نسخة 2.م».
pub fn copy_name(name: &str, n: usize) -> String {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    if n <= 1 { format!("{stem} - نسخة{ext}") } else { format!("{stem} - نسخة {n}{ext}") }
}

fn copy_tree(source: &Path, target: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(source)?;
    if meta.file_type().is_symlink() {
        // الرابط يُنسخ رابطاً (لا يُتبع): لا يُسحب محتوى من خارج المشروع
        #[cfg(unix)]
        std::os::unix::fs::symlink(fs::read_link(source)?, target)?;
        return Ok(());
    }
    if meta.is_dir() {
        fs::create_dir(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            copy_tree(&entry.path(), &target.join(entry.file_name()))?;
        }
        return Ok(());
    }
    fs::copy(source, target).map(|_| ())
}

/// ينسخ from إلى داخل المجلد to_dir. إن وُجد اسمه هناك أخذت النسخة اسماً جديداً. يرجع مسار النسخة.
pub fn copy(root: &Path, from: &str, to_dir: &str) -> Result<String, String> {
    if from.is_empty() {
        return Err("جذر المشروع لا يُنسخ".into());
    }
    if to_dir == from || to_dir.starts_with(&format!("{from}/")) {
        return Err("لا يُنسخ مجلد إلى داخل نفسه".into());
    }
    let source = resolve(root, from, false)?;
    if !exists(&source) {
        return Err(format!("'{from}' لم يعد موجوداً"));
    }
    let dir = resolve(root, to_dir, true)?;
    if !dir.is_dir() {
        return Err("المجلد الهدف غير موجود".into());
    }
    let name = last_name(from);
    let mut candidate = name.to_string();
    let mut n = 0;
    while exists(&dir.join(&candidate)) {
        n += 1;
        candidate = copy_name(name, n);
    }
    let rel = if to_dir.is_empty() { candidate.clone() } else { format!("{to_dir}/{candidate}") };
    let target = resolve(root, &rel, false)?;
    copy_tree(&source, &target).map_err(|e| format!("تعذّر النسخ: {e}"))?;
    Ok(rel)
}

/// المسارات بلا ما هو داخل مسار آخر منها (حذف المجلد يكفي عن حذف ما فيه).
fn top_level(paths: &[String]) -> Vec<&String> {
    paths.iter().filter(|p| !paths.iter().any(|q| p.starts_with(&format!("{q}/")))).collect()
}

fn targets(root: &Path, paths: &[String]) -> Result<Vec<PathBuf>, String> {
    let mut out = Vec::new();
    for rel in top_level(paths) {
        if rel.is_empty() {
            return Err("جذر المشروع لا يُحذف".into());
        }
        let path = resolve(root, rel, false)?;
        if exists(&path) && !out.contains(&path) {
            out.push(path);
        }
    }
    Ok(out)
}

/// حذف نهائي (حين لا سلة مهملات): الرابط الرمزي يُحذف هو لا هدفه.
pub fn delete(root: &Path, paths: &[String]) -> Result<(), String> {
    for path in targets(root, paths)? {
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        let done = if meta.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
        done.map_err(|e| format!("تعذّر حذف '{}': {e}", path.display()))?;
    }
    Ok(())
}

#[derive(Serialize, Debug)]
pub struct Found {
    pub path: String,
    pub dir: bool,
}
#[derive(Serialize, Debug)]
pub struct FindResult {
    pub items: Vec<Found>,
    /// النتائج أكثر مما عُرض، أو المشروع أكبر مما بُحث فيه.
    pub truncated: bool,
}

const FIND_RESULTS: usize = 300;
const FIND_VISITED: usize = 60_000;

/// بحث سريع بالاسم في المشروع كله (لا يتبع الروابط الرمزية، ولا يدخل مجلدات الأدوات).
pub fn find(root: &Path, query: &str, hidden: bool) -> Result<FindResult, String> {
    let needle = query.trim().to_lowercase();
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    let mut visited = 0;
    let mut queue = std::collections::VecDeque::from([(root, String::new())]);
    if needle.is_empty() {
        return Ok(FindResult { items, truncated: false });
    }
    while let Some((dir, prefix)) = queue.pop_front() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            if (!hidden && name.starts_with('.')) || matches!(name.as_str(), "node_modules" | "target" | "__pycache__" | ".git") {
                continue;
            }
            visited += 1;
            let Ok(kind) = entry.file_type() else { continue };
            let rel = format!("{prefix}{name}");
            if name.to_lowercase().contains(&needle) {
                items.push(Found { path: rel.clone(), dir: kind.is_dir() });
            }
            if items.len() >= FIND_RESULTS || visited >= FIND_VISITED {
                return Ok(FindResult { items, truncated: true });
            }
            if kind.is_dir() {
                queue.push_back((entry.path(), format!("{rel}/")));
            }
        }
    }
    Ok(FindResult { items, truncated: false })
}

// ------------------------------------------------------------------ المراقبة

/// مراقبة القرص: جذر المشروع والمجلدات المفتوحة في الشجرة (غير متكررة، فلا تُفتح مراقبة لكل مجلد في مشروع كبير).
#[derive(Default)]
pub struct TreeWatch(Mutex<Option<Watching>>);

struct Watching {
    root: PathBuf,
    watcher: RecommendedWatcher,
    watched: HashSet<PathBuf>,
}

fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(rel.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/"))
}

fn start(app: AppHandle, root: PathBuf) -> Result<Watching, String> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            if matches!(event.kind, notify::EventKind::Access(_)) {
                return;
            }
            for path in event.paths {
                let _ = tx.send(path);
            }
        }
    })
    .map_err(|e| format!("تعذّر بدء مراقبة الملفات: {e}"))?;
    let base = root.clone();
    // الأحداث تُجمع لحظات ثم تُبلَّغ الواجهة بالمجلدات التي تغيّر محتواها (مرة لكل دفعة)
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut paths = vec![first];
            let deadline = std::time::Instant::now() + Duration::from_millis(120);
            while let Ok(more) = rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now())) {
                paths.push(more);
            }
            let mut dirs: Vec<String> = Vec::new();
            for path in paths {
                // تغيّر العنصر يخص مجلده الأب (ظهر، اختفى، تغيّر اسمه أو محتواه)
                if let Some(rel) = path.parent().and_then(|p| relative(&base, p)) {
                    if !dirs.contains(&rel) {
                        dirs.push(rel);
                    }
                }
            }
            if !dirs.is_empty() {
                let _ = app.emit("tree-changed", dirs);
            }
        }
    });
    Ok(Watching { root, watcher, watched: HashSet::new() })
}

/// تضبط المجلدات المراقَبة: الجذر وما فُتح في الشجرة. تُستدعى عند فتح المشروع وكلما فُتح مجلد أو طُوي.
#[tauri::command(async)]
pub fn tree_watch(app: AppHandle, state: State<AppState>, dirs: Vec<String>) -> Result<(), String> {
    let root = project(&state)?.canonicalize().map_err(|e| e.to_string())?;
    let mut guard = state.tree.0.lock().unwrap();
    if guard.as_ref().map(|w| w.root != root).unwrap_or(true) {
        *guard = Some(start(app, root.clone())?);
    }
    let watching = guard.as_mut().unwrap();
    let mut wanted: HashSet<PathBuf> = HashSet::from([root.clone()]);
    for dir in &dirs {
        if let Ok(path) = resolve(&root, dir, true) {
            if path.is_dir() {
                wanted.insert(path);
            }
        }
    }
    for gone in watching.watched.difference(&wanted).cloned().collect::<Vec<_>>() {
        let _ = watching.watcher.unwatch(&gone);
        watching.watched.remove(&gone);
    }
    for path in wanted {
        if !watching.watched.contains(&path) && watching.watcher.watch(&path, RecursiveMode::NonRecursive).is_ok() {
            watching.watched.insert(path);
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ الأوامر

#[tauri::command(async)]
pub fn tree_list(state: State<AppState>, dir: String, hidden: bool) -> Result<Vec<TreeEntry>, String> {
    list_dir(&project(&state)?, &dir, hidden)
}

#[tauri::command(async)]
pub fn tree_create(state: State<AppState>, path: String, dir: bool) -> Result<(), String> {
    create(&project(&state)?, &path, dir)
}

#[tauri::command(async)]
pub fn tree_rename(state: State<AppState>, from: String, to: String) -> Result<(), String> {
    rename(&project(&state)?, &from, &to)
}

#[tauri::command(async)]
pub fn tree_copy(state: State<AppState>, from: String, to_dir: String) -> Result<String, String> {
    copy(&project(&state)?, &from, &to_dir)
}

/// إلى سلة مهملات النظام (يُستعاد منها). إن تعذّر رجع الخطأ، والواجهة تعرض الحذف النهائي صراحة.
#[tauri::command(async)]
pub fn tree_trash(state: State<AppState>, paths: Vec<String>) -> Result<(), String> {
    let root = project(&state)?;
    // MCE_TRASH_DIR (للاختبارات الآلية): «السلة» مجلد يُنقل إليه المحذوف، فلا تُملأ سلة المستخدم
    if let Ok(dir) = std::env::var("MCE_TRASH_DIR") {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        for (i, path) in targets(&root, &paths)?.into_iter().enumerate() {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
            fs::rename(&path, Path::new(&dir).join(format!("{stamp}-{i}-{name}"))).map_err(|e| format!("تعذّر النقل إلى السلة: {e}"))?;
        }
        return Ok(());
    }
    for path in targets(&root, &paths)? {
        trash::delete(&path).map_err(|e| format!("تعذّر النقل إلى سلة المهملات: {e}"))?;
    }
    Ok(())
}

#[tauri::command(async)]
pub fn tree_delete(state: State<AppState>, paths: Vec<String>) -> Result<(), String> {
    delete(&project(&state)?, &paths)
}

#[tauri::command(async)]
pub fn tree_find(state: State<AppState>, query: String, hidden: bool) -> Result<FindResult, String> {
    find(&project(&state)?, &query, hidden)
}

/// يُظهر العنصر في مدير ملفات النظام.
#[tauri::command(async)]
pub fn tree_reveal(state: State<AppState>, path: String) -> Result<(), String> {
    let target = resolve(&project(&state)?, &path, false)?;
    tauri_plugin_opener::reveal_item_in_dir(&target).map_err(|e| format!("تعذّر فتح مدير الملفات: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-tree-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("مشروع/ادوات")).unwrap();
        fs::create_dir_all(dir.join("خارج")).unwrap();
        fs::write(dir.join("خارج/سر.txt"), "سر").unwrap();
        fs::write(dir.join("مشروع/ا.م"), "ا").unwrap();
        fs::write(dir.join("مشروع/ادوات/قياس.م"), "ق").unwrap();
        dir
    }

    #[test]
    fn entry_names_are_validated() {
        for good in ["س.م", "ملف بفراغ.م", ".مخفي", "main.م", "مجلد", "a(1)+b,c.txt"] {
            assert!(check_entry_name(good).is_ok(), "{good}");
        }
        for bad in ["", "  ", ".", "..", "ا/ب", "ا\\ب", "س:ص", "س*", "س?", "\"س\"", "<س>", "س|ص", "-خيار", " س", "س ", "س.", "سطر\nجديد", &"س".repeat(200)] {
            assert!(check_entry_name(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn nothing_escapes_the_project_root() {
        let dir = temp("escape");
        let root = dir.join("مشروع");
        for bad in ["../خارج/سر.txt", "ادوات/../../خارج", "/etc/passwd", "ادوات//قياس.م", "./ا.م", "ا\\ب", "ادوات/.."] {
            assert!(resolve(&root, bad, true).is_err(), "{bad}");
            assert!(create(&root, bad, false).is_err(), "{bad}");
            assert!(rename(&root, "ا.م", bad).is_err(), "{bad}");
            assert!(rename(&root, bad, "جديد.م").is_err(), "{bad}");
            assert!(copy(&root, bad, "").is_err(), "{bad}");
            assert!(delete(&root, &[bad.to_string()]).is_err(), "{bad}");
        }
        assert!(delete(&root, &[String::new()]).is_err(), "الجذر لا يُحذف");
        assert!(rename(&root, "", "س").is_err());
        assert!(dir.join("خارج/سر.txt").is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_be_used_to_leave_the_root() {
        let dir = temp("links");
        let root = dir.join("مشروع");
        std::os::unix::fs::symlink(dir.join("خارج"), root.join("رابط")).unwrap();
        std::os::unix::fs::symlink(dir.join("خارج/سر.txt"), root.join("ملف_رابط")).unwrap();
        std::os::unix::fs::symlink(root.join("ادوات"), root.join("داخلي")).unwrap();
        // عبر الرابط: لا قراءة ولا سرد ولا إنشاء ولا نقل ولا حذف
        assert!(resolve(&root, "رابط/سر.txt", true).is_err());
        assert!(resolve(&root, "رابط", true).is_err(), "سرد مجلد خارجي");
        assert!(resolve(&root, "ملف_رابط", true).is_err(), "قراءة ملف خارجي");
        assert!(list_dir(&root, "رابط", true).is_err());
        assert!(create(&root, "رابط/جديد.م", false).is_err());
        assert!(rename(&root, "ا.م", "رابط/ا.م").is_err());
        assert!(rename(&root, "رابط/سر.txt", "سر.txt").is_err());
        assert!(copy(&root, "ا.م", "رابط").is_err());
        assert!(delete(&root, &["رابط/سر.txt".into()]).is_err());
        assert!(dir.join("خارج/سر.txt").is_file() && !dir.join("خارج/جديد.م").exists() && !dir.join("خارج/ا.م").exists());
        // رابط إلى داخل المشروع يعمل
        assert_eq!(list_dir(&root, "داخلي", false).unwrap(), [TreeEntry { name: "قياس.م".into(), dir: false, link: false }]);
        // الرابط نفسه عنصر: يُسرد، يُعاد تسميته، ويُحذف هو لا هدفه
        let listed = list_dir(&root, "", false).unwrap();
        assert!(listed.contains(&TreeEntry { name: "رابط".into(), dir: true, link: true }));
        rename(&root, "رابط", "رابط2").unwrap();
        delete(&root, &["رابط2".into(), "ملف_رابط".into()]).unwrap();
        assert!(dir.join("خارج/سر.txt").is_file() && !exists(&root.join("رابط2")));
        // نسخ مجلد فيه رابط خارجي لا يسحب محتوى الخارج
        std::os::unix::fs::symlink(dir.join("خارج"), root.join("ادوات/رابط")).unwrap();
        let copied = copy(&root, "ادوات", "").unwrap();
        assert!(fs::symlink_metadata(root.join(&copied).join("رابط")).unwrap().file_type().is_symlink());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn create_rename_move_copy_delete() {
        let dir = temp("ops");
        let root = dir.join("مشروع");
        create(&root, "جديد.م", false).unwrap();
        create(&root, "مجلد", true).unwrap();
        create(&root, "مجلد/داخل.م", false).unwrap();
        assert!(create(&root, "جديد.م", false).unwrap_err().contains("يوجد عنصر"));
        assert!(create(&root, "مجلد", true).is_err());
        assert!(create(&root, "غائب/س.م", false).is_err(), "الأب غير موجود");
        assert!(create(&root, "س:ص.م", false).is_err());
        // إعادة تسمية ونقل، بلا كتابة فوق موجود ولا نقل مجلد إلى داخله
        fs::write(root.join("جديد.م"), "محتوى").unwrap();
        rename(&root, "جديد.م", "مجلد/منقول.م").unwrap();
        assert_eq!(fs::read_to_string(root.join("مجلد/منقول.م")).unwrap(), "محتوى");
        assert!(rename(&root, "ا.م", "مجلد/منقول.م").unwrap_err().contains("يوجد عنصر"));
        assert!(rename(&root, "مجلد", "مجلد/داخله").unwrap_err().contains("داخل نفسه"));
        assert!(rename(&root, "غير_موجود.م", "س.م").is_err());
        rename(&root, "مجلد", "ادوات/مجلد").unwrap();
        assert!(root.join("ادوات/مجلد/داخل.م").is_file());
        // النسخ: اسم جديد عند التعارض، ومجلد كامل
        assert_eq!(copy(&root, "ا.م", "").unwrap(), "ا - نسخة.م");
        assert_eq!(copy(&root, "ا.م", "").unwrap(), "ا - نسخة 2.م");
        assert_eq!(copy(&root, "ا.م", "ادوات").unwrap(), "ادوات/ا.م");
        assert_eq!(copy(&root, "ادوات", "").unwrap(), "ادوات - نسخة");
        assert!(root.join("ادوات - نسخة/مجلد/منقول.م").is_file());
        assert!(copy(&root, "ادوات", "ادوات/مجلد").unwrap_err().contains("داخل نفسه"));
        assert_eq!(copy_name(".مخفي", 1), ".مخفي - نسخة");
        assert_eq!(copy_name("ارشيف.tar.gz", 3), "ارشيف.tar - نسخة 3.gz");
        // الحذف: المجلد يغني عما فيه
        delete(&root, &["ادوات/مجلد/داخل.م".into(), "ادوات/مجلد".into(), "ا - نسخة.م".into()]).unwrap();
        assert!(!root.join("ادوات/مجلد").exists() && !root.join("ا - نسخة.م").exists() && root.join("ادوات/قياس.م").is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn listing_and_finding() {
        let dir = temp("list");
        let root = dir.join("مشروع");
        fs::write(root.join(".مخفي"), "").unwrap();
        fs::create_dir_all(root.join("node_modules/حزمة")).unwrap();
        fs::write(root.join("node_modules/حزمة/قياس.js"), "").unwrap();
        let names = |hidden| {
            let mut n: Vec<String> = list_dir(&root, "", hidden).unwrap().into_iter().map(|e| e.name).collect();
            n.sort();
            n
        };
        assert_eq!(names(false), ["node_modules", "ا.م", "ادوات"]);
        assert_eq!(names(true), [".مخفي", "node_modules", "ا.م", "ادوات"]);
        let found: Vec<String> = find(&root, "قيا", false).unwrap().items.into_iter().map(|f| f.path).collect();
        assert_eq!(found, ["ادوات/قياس.م"]);
        assert!(find(&root, "مخفي", false).unwrap().items.is_empty());
        assert_eq!(find(&root, "مخفي", true).unwrap().items.len(), 1);
        assert!(find(&root, "  ", true).unwrap().items.is_empty());
        // مجلد بآلاف الملفات يُسرد كاملاً
        fs::create_dir(root.join("كبير")).unwrap();
        for i in 0..3000 {
            fs::write(root.join(format!("كبير/ملف_{i}.م")), "").unwrap();
        }
        assert_eq!(list_dir(&root, "كبير", false).unwrap().len(), 3000);
        assert!(find(&root, "ملف_", false).unwrap().truncated);
        let _ = fs::remove_dir_all(dir);
    }
}
