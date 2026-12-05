//! روابط خارجية: لا يُفتح من المحرر إلا صفحات موقع اللغة (قائمة سماح بنطاق واحد)، في المتصفح الافتراضي للنظام لا
//! داخل المحرر، وبنقر المستخدم وحده (الواجهة لا تستدعي الأمر إلا من زر).

use tauri::Url;

/// النطاق الوحيد المسموح: موقع اللغة (منه فهرس الأخطاء ‎/docs/errors/catalog/#E0138‎).
pub const ALLOWED_HOST: &str = "meemlang.org";

/// الرابط إن كان https إلى meemlang.org بلا اسم مستخدم ولا منفذ آخر؛ وإلا سبب الرفض.
pub fn allowed(url: &str) -> Result<Url, String> {
    let parsed = Url::parse(url).map_err(|_| format!("Not a valid link: {url}"))?;
    let ok = parsed.scheme() == "https"
        && parsed.host_str() == Some(ALLOWED_HOST)
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed.port().is_none();
    if ok { Ok(parsed) } else { Err(format!("The editor opens only https://{ALLOWED_HOST} links: {url}")) }
}

/// يفتح صفحة من موقع اللغة في المتصفح الافتراضي.
#[tauri::command]
pub fn open_site_url(url: String) -> Result<(), String> {
    let url = allowed(&url)?;
    crate::open_external(url.as_str(), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_https_pages_of_the_language_site_are_allowed() {
        for good in ["https://meemlang.org/docs/errors/catalog/#E0138", "https://meemlang.org/", "https://MEEMLANG.org/docs/"] {
            assert!(allowed(good).is_ok(), "{good}");
        }
        for bad in [
            "http://meemlang.org/docs/",
            "https://meemlang.org.evil.com/",
            "https://evil.com/meemlang.org",
            "https://sub.meemlang.org/",
            "https://meemlang.org@evil.com/",
            "https://user@meemlang.org/",
            "https://meemlang.org:8443/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "meemlang.org/docs",
            "",
        ] {
            assert!(allowed(bad).is_err(), "{bad}");
        }
    }
}
