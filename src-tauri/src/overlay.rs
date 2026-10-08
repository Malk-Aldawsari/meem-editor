//! نسخة ظلّ مؤقتة لملفات المشروع المصدرية، فيها محتوى المحرر غير المحفوظ فوق ما على القرص.
//!
//! المجمّع يحلّ `استورد` بقراءة الملفات من القرص. ليرى الفحص (والإصلاح ووصف الوحدات) ما في المحرر
//! من تعديلات لم تُحفظ دون أن يُكتب شيء في مجلد المشروع، تُنسخ ملفات `.م` إلى مجلد مؤقت بالبنية
//! نفسها ويُكتب فوقها محتوى الملفات المفتوحة المعدّلة، ثم يُشغَّل المجمّع هناك. النسخ تزايدي:
//! لا يُعاد نسخ ملف لم يتغير حجمه ولا وقت تعديله.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::Deserialize;

use crate::files::{project_sources, validate_name};

/// محتوى ملف مفتوح في المحرر (قد يخالف ما على القرص).
#[derive(Clone, Debug, Deserialize)]
pub struct Buffer {
    pub name: String,
    pub content: String,
}

#[derive(Default)]
pub struct Overlay {
    root: Option<PathBuf>,
    project: Option<PathBuf>,
    /// ما نُسخ من القرص: الاسم النسبي ← (الحجم، وقت التعديل) عند النسخ.
    copied: HashMap<String, (u64, Option<SystemTime>)>,
    /// ملفات كُتبت من المحرر (تُعاد من القرص أو تُحذف حين لا تبقى معدّلة).
    buffered: HashSet<String>,
}

impl Overlay {
    /// يجعل نسخة الظل مطابقة للمشروع ثم يكتب فوقها محتوى الملفات المعدّلة، ويرجع جذرها.
    pub fn prepare(&mut self, project: &Path, buffers: &[Buffer]) -> Result<PathBuf, String> {
        for b in buffers {
            validate_name(&b.name)?;
        }
        if self.project.as_deref() != Some(project) {
            self.clear();
            self.project = Some(project.to_path_buf());
        }
        let root = match &self.root {
            Some(r) if r.is_dir() => r.clone(),
            _ => {
                let r = std::env::temp_dir().join(format!("mce-overlay-{}", std::process::id()));
                let _ = fs::remove_dir_all(&r);
                fs::create_dir_all(&r).map_err(|e| format!("تعذّر إنشاء مجلد الفحص المؤقت: {e}"))?;
                self.copied.clear();
                self.buffered.clear();
                self.root = Some(r.clone());
                r
            }
        };
        let fail = |e: std::io::Error| format!("تعذّر تجهيز نسخة الفحص المؤقتة: {e}");

        let sources: HashSet<String> = project_sources(project).into_iter().collect();
        let wanted: HashSet<&str> = buffers.iter().map(|b| b.name.as_str()).collect();
        // ما زال من المشروع، وما كان من المحرر ولم يعد معدّلاً
        let stale: Vec<String> = self
            .copied
            .keys()
            .filter(|n| !sources.contains(*n))
            .chain(self.buffered.iter().filter(|n| !wanted.contains(n.as_str())))
            .cloned()
            .collect();
        for name in stale {
            let _ = fs::remove_file(root.join(&name));
            self.copied.remove(&name);
            self.buffered.remove(&name);
        }
        for name in &sources {
            if wanted.contains(name.as_str()) {
                continue;
            }
            let source = project.join(name);
            let Ok(meta) = fs::metadata(&source) else { continue };
            let stamp = (meta.len(), meta.modified().ok());
            if self.copied.get(name) == Some(&stamp) {
                continue;
            }
            let target = root.join(name);
            if let Some(dir) = target.parent() {
                fs::create_dir_all(dir).map_err(fail)?;
            }
            fs::copy(&source, &target).map_err(fail)?;
            self.copied.insert(name.clone(), stamp);
        }
        for b in buffers {
            let target = root.join(&b.name);
            if let Some(dir) = target.parent() {
                fs::create_dir_all(dir).map_err(fail)?;
            }
            fs::write(&target, b.content.as_bytes()).map_err(fail)?;
            self.copied.remove(&b.name);
            self.buffered.insert(b.name.clone());
        }
        Ok(root)
    }

    pub fn clear(&mut self) {
        if let Some(root) = self.root.take() {
            let _ = fs::remove_dir_all(root);
        }
        self.project = None;
        self.copied.clear();
        self.buffered.clear();
    }
}

impl Drop for Overlay {
    fn drop(&mut self) {
        self.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_project(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("mce-overlay-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("ادوات")).unwrap();
        fs::create_dir_all(dir.join("my_compiler")).unwrap();
        fs::write(dir.join("my_compiler/__init__.py"), "").unwrap();
        fs::write(dir.join("my_compiler/داخل_الحزمة.م"), "x").unwrap();
        fs::write(dir.join("رئيسي.م"), "استورد مكتبه\n").unwrap();
        fs::write(dir.join("مكتبه.م"), "داله ا() عدد:\n    ارجع 1\n").unwrap();
        fs::write(dir.join("ادوات/قياس.م"), "ثابت ط = 3\n").unwrap();
        fs::write(dir.join("ملاحظات.txt"), "ليس مصدراً").unwrap();
        dir
    }

    fn buffer(name: &str, content: &str) -> Buffer {
        Buffer { name: name.into(), content: content.into() }
    }

    fn read(root: &Path, name: &str) -> Option<String> {
        fs::read_to_string(root.join(name)).ok()
    }

    #[test]
    fn mirrors_sources_and_overlays_unsaved_buffers() {
        let project = temp_project("mirror");
        let mut overlay = Overlay::default();
        let root = overlay.prepare(&project, &[buffer("مكتبه.م", "معدّل غير محفوظ")]).unwrap();
        assert_ne!(root, project);
        assert_eq!(read(&root, "رئيسي.م").as_deref(), Some("استورد مكتبه\n"));
        assert_eq!(read(&root, "ادوات/قياس.م").as_deref(), Some("ثابت ط = 3\n"));
        assert_eq!(read(&root, "مكتبه.م").as_deref(), Some("معدّل غير محفوظ"));
        // غير المصادر وحزمة المجمّع لا تُنسخ، والمشروع نفسه لا يُمسّ
        assert!(read(&root, "ملاحظات.txt").is_none());
        assert!(!root.join("my_compiler").exists());
        assert_eq!(read(&project, "مكتبه.م").as_deref(), Some("داله ا() عدد:\n    ارجع 1\n"));

        // حين يُحفظ الملف أو يُتراجع عن تعديله: تعود نسخة القرص
        let root = overlay.prepare(&project, &[]).unwrap();
        assert_eq!(read(&root, "مكتبه.م").as_deref(), Some("داله ا() عدد:\n    ارجع 1\n"));

        // ملف جديد لم يُحفظ قط يظهر ثم يختفي؛ وملف حُذف من المشروع يُحذف من النسخة
        let root = overlay.prepare(&project, &[buffer("جديد.م", "اطبع(1)"), buffer("ادوات/اخر.م", "س")]).unwrap();
        assert_eq!(read(&root, "جديد.م").as_deref(), Some("اطبع(1)"));
        assert_eq!(read(&root, "ادوات/اخر.م").as_deref(), Some("س"));
        fs::remove_file(project.join("ادوات/قياس.م")).unwrap();
        fs::write(project.join("رئيسي.م"), "تغيّر على القرص وحجمه مختلف\n").unwrap();
        let root = overlay.prepare(&project, &[]).unwrap();
        assert!(read(&root, "جديد.م").is_none() && read(&root, "ادوات/اخر.م").is_none());
        assert!(read(&root, "ادوات/قياس.م").is_none());
        assert_eq!(read(&root, "رئيسي.م").as_deref(), Some("تغيّر على القرص وحجمه مختلف\n"));

        overlay.clear();
        assert!(!root.exists());
        let _ = fs::remove_dir_all(project);
    }

    #[test]
    fn rejects_buffer_names_outside_the_project() {
        let project = temp_project("names");
        let mut overlay = Overlay::default();
        for bad in ["../خارج.م", "/tmp/مطلق.م", "ا/../../ب.م", "-خيار.م", "بلا_امتداد"] {
            assert!(overlay.prepare(&project, &[buffer(bad, "x")]).is_err(), "{bad}");
        }
        overlay.clear();
        let _ = fs::remove_dir_all(project);
    }
}
