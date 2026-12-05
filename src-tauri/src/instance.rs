//! مثيل واحد للمحرر، وفتح الملفات الممرَّرة عند التشغيل (`meem-editor ملف.م`، ومنه النقر المزدوج على ملف .م).
//!
//! أول تشغيل يحجز مقبس يونكس (`$XDG_RUNTIME_DIR/meem-editor.sock`، أو ‎/tmp/meem-editor-<uid>.sock‎ بأذونات 0600،
//! أو `$MCE_INSTANCE_SOCKET` للاختبارات) ويستمع عليه. تشغيل ثانٍ يجد المقبس حياً فيرسل إليه مسارات ملفاته (سطراً لكل
//! مسار، كاملة) ويخرج؛ والأول يُبرز نافذته ويرسل إلى الواجهة الحدث "open-files". بلا D-Bus ولا مكتبة إضافية.
//! مقبس باقٍ من تشغيل انتهى فجأة (لا أحد يستمع عليه) يُحذف ويُحجز من جديد.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// ملفات وصلت قبل أن تجهز الواجهة (وسائط أول تشغيل): تأخذها الواجهة مرة واحدة بعد تحميل المشروع.
#[derive(Default)]
pub struct PendingFiles(pub Mutex<Vec<String>>);

pub enum Claim {
    /// هذا هو المثيل الوحيد: يستمع، والملفات الممرَّرة تُفتح فيه.
    Primary(UnixListener),
    /// مثيل آخر يعمل وقد وصلته الملفات: على هذا التشغيل أن يخرج.
    Forwarded,
    /// تعذّر المقبس (مجلد بلا كتابة...): يعمل المحرر بلا مثيل واحد.
    Unavailable,
}

pub fn socket_path() -> PathBuf {
    if let Some(path) = std::env::var_os("MCE_INSTANCE_SOCKET").filter(|p| !p.is_empty()) {
        return PathBuf::from(path);
    }
    match std::env::var_os("XDG_RUNTIME_DIR").filter(|p| !p.is_empty()) {
        Some(dir) => PathBuf::from(dir).join("meem-editor.sock"),
        None => {
            // مالك /proc/self هو المستخدم الحالي: مقبس لكل مستخدم بلا unsafe
            let uid = std::fs::metadata("/proc/self").map(|m| m.uid()).unwrap_or(0);
            std::env::temp_dir().join(format!("meem-editor-{uid}.sock"))
        }
    }
}

/// وسائط التشغيل التي هي مسارات (لا خيارات)، كاملة نسبةً لمجلد التشغيل.
pub fn path_args(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.is_empty() && !a.starts_with('-'))
        .map(|a| {
            let p = PathBuf::from(&a);
            let full = if p.is_absolute() { p } else { cwd.join(p) };
            full.canonicalize().unwrap_or(full).to_string_lossy().to_string()
        })
        .collect()
}

/// يحجز المثيل الواحد، أو يرسل الملفات إلى المثيل الذي يعمل.
pub fn claim(socket: &Path, files: &[String]) -> Claim {
    if let Ok(mut stream) = UnixStream::connect(socket) {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        let mut message = String::new();
        for f in files {
            message.push_str(f);
            message.push('\n');
        }
        // سطر فارغ في الآخر: نهاية الرسالة (ولو بلا ملفات: يكفي أن تُبرَز النافذة)
        message.push('\n');
        if stream.write_all(message.as_bytes()).is_ok() {
            return Claim::Forwarded;
        }
    }
    // لا أحد يستمع: مقبس باقٍ من تشغيل سابق، أو لا مقبس
    let _ = std::fs::remove_file(socket);
    match UnixListener::bind(socket) {
        Ok(listener) => {
            let _ = std::fs::set_permissions(socket, std::fs::Permissions::from_mode(0o600));
            Claim::Primary(listener)
        }
        Err(_) => Claim::Unavailable,
    }
}

/// يقرأ رسالة مثيل آخر: مسارات حتى السطر الفارغ.
pub fn read_message(stream: UnixStream) -> Vec<String> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut files = Vec::new();
    for line in BufReader::new(stream).lines() {
        match line {
            Ok(l) if l.is_empty() => break,
            Ok(l) => files.push(l),
            Err(_) => break,
        }
    }
    files
}

#[derive(Clone, Serialize)]
struct OpenFiles {
    files: Vec<String>,
}

/// يستمع في خيط خلفي: كل رسالة تُبرز النافذة وتصل الواجهة حدثاً.
pub fn serve(listener: UnixListener, app: AppHandle) {
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let files = read_message(stream);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            crate::crashlog::log("info", "instance", &format!("another launch passed {} file(s)", files.len()));
            let _ = app.emit("open-files", OpenFiles { files });
        }
    });
}

/// الإغلاق السليم: لا يبقى المقبس (التشغيل التالي يحجزه على أي حال).
pub fn release(socket: &Path) {
    let _ = std::fs::remove_file(socket);
}

/// الملفات الممرَّرة لأول تشغيل، مرة واحدة (بعد أن تحمّل الواجهة مشروعها).
#[tauri::command]
pub fn take_open_files(pending: tauri::State<PendingFiles>) -> Vec<String> {
    let files = std::mem::take(&mut *pending.0.lock().unwrap());
    if !files.is_empty() {
        // العدد وحده (لا مسارات ولا محتوى في السجل)
        crate::crashlog::log("info", "start", &format!("files passed at start: {}", files.len()));
    }
    files
}

/// ما يفعله المحرر بمسار وصله: ملف داخل المشروع المفتوح (name نسبي فيه)، أو ملف خارجه، أو مجلد.
#[derive(Debug, PartialEq, Serialize)]
pub struct OpenTarget {
    pub path: String,
    pub is_dir: bool,
    /// اسمه في المشروع المفتوح إن كان داخله (بعد حل الروابط الرمزية في الطرفين).
    pub name: Option<String>,
    /// المجلد الذي فيه (ليصير المشروع إن كان الملف خارج المفتوح).
    pub parent: String,
}

pub fn classify(path: &str, project: Option<&Path>) -> OpenTarget {
    let full = PathBuf::from(path).canonicalize().unwrap_or_else(|_| PathBuf::from(path));
    let root = project.and_then(|p| p.canonicalize().ok());
    let name = root
        .as_ref()
        .and_then(|r| full.strip_prefix(r).ok())
        .map(|rel| rel.to_string_lossy().to_string())
        .filter(|rel| !rel.is_empty());
    OpenTarget {
        is_dir: full.is_dir(),
        parent: full.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        path: full.to_string_lossy().to_string(),
        name,
    }
}

/// يصنّف المسارات الواصلة نسبةً للمشروع المفتوح الآن.
#[tauri::command]
pub fn open_targets(state: tauri::State<crate::AppState>, paths: Vec<String>) -> Vec<OpenTarget> {
    let project = state.settings.lock().unwrap().project_path().ok();
    paths.iter().map(|p| classify(p, project.as_deref())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_socket(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("mce-instance-test-{}-{tag}.sock", std::process::id()))
    }

    #[test]
    fn second_launch_forwards_its_files_to_the_first_and_a_stale_socket_is_reclaimed() {
        let socket = temp_socket("forward");
        let Claim::Primary(listener) = claim(&socket, &[]) else { panic!("الأول لم يحجز") };
        let mode = std::fs::metadata(&socket).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let files = vec!["/مشروع/ملف عربي.me".to_string(), "/مشروع/ب.me".to_string()];
        let reader = std::thread::spawn(move || read_message(listener.accept().unwrap().0));
        assert!(matches!(claim(&socket, &files), Claim::Forwarded));
        assert_eq!(reader.join().unwrap(), files);
        // انتهى الأول فجأة: المقبس باقٍ ولا أحد يستمع؛ التشغيل التالي يحجزه
        assert!(socket.exists());
        assert!(matches!(claim(&socket, &[]), Claim::Primary(_)));
        release(&socket);
        assert!(!socket.exists());
    }

    #[test]
    fn targets_inside_the_project_are_named_relative_even_through_a_symlink() {
        let root = std::env::temp_dir().join(format!("mce-instance-proj-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("مشروع/فرعي")).unwrap();
        std::fs::write(root.join("مشروع/فرعي/ملف عربي.me"), "اطبع(1)\n").unwrap();
        std::fs::write(root.join("خارج.me"), "").unwrap();
        std::os::unix::fs::symlink(root.join("مشروع"), root.join("رابط")).unwrap();
        let project = root.join("رابط");
        let inside = classify(root.join("مشروع/فرعي/ملف عربي.me").to_str().unwrap(), Some(&project));
        assert_eq!(inside.name.as_deref(), Some("فرعي/ملف عربي.me"));
        assert!(!inside.is_dir);
        let outside = classify(root.join("خارج.me").to_str().unwrap(), Some(&project));
        assert_eq!(outside.name, None);
        assert_eq!(outside.parent, root.canonicalize().unwrap().to_string_lossy());
        assert!(classify(root.join("مشروع/فرعي").to_str().unwrap(), None).is_dir);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_non_option_arguments_are_files_and_they_become_absolute() {
        let cwd = Path::new("/مشروع");
        let got = path_args(["ا.me".into(), "--flag".into(), "/مطلق/ب.me".into(), String::new()], cwd);
        assert_eq!(got, ["/مشروع/ا.me", "/مطلق/ب.me"]);
    }
}
