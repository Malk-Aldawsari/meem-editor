use std::path::Path;

/// الحزمة المضمَّنة من المجمّع مثبَّتة بإصدارها وعقدها في meem-bundle.json. البناء يُرفض إن كانت الحزمة
/// المنسوخة إلى الموارد (resources/meem، يضعها scripts/prepare-bundle.sh) بإصدار أو عقد آخر، وبناء الإصدار
/// (release) يُرفض إن لم تكن الحزمة هناك أصلاً: لا تُنتَج حزمة محرر بلا مجمّع أو بمجمّع غير المقصود.
fn main() {
    println!("cargo:rerun-if-changed=meem-bundle.json");
    println!("cargo:rerun-if-changed=resources/meem/bundle-info.json");
    println!("cargo:rerun-if-env-changed=MEEM_ALLOW_NO_BUNDLE");
    let read = |path: &str| -> Option<serde_json::Value> { serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok() };
    let pin = read("meem-bundle.json").expect("src-tauri/meem-bundle.json مفقود أو ليس JSON: شغّل scripts/pin-bundle.sh");
    let version = pin["version"].as_str().expect("meem-bundle.json: لا version").to_string();
    let contract = pin["contract"].as_u64().expect("meem-bundle.json: لا contract");
    println!("cargo:rustc-env=MEEM_PIN_VERSION={version}");
    println!("cargo:rustc-env=MEEM_PIN_CONTRACT={contract}");
    // اسم النسخة المثبَّتة في ‎../.bundles‎ (تجدها نسخة التطوير وحدها)
    println!("cargo:rustc-env=MEEM_PIN_NAME={}", pin["name"].as_str().unwrap_or(""));
    // إيداع المجمّع الذي بُنيت منه الحزمة المثبَّتة: حزمتان بالإصدار نفسه يفرّق بينهما
    println!("cargo:rustc-env=MEEM_PIN_COMMIT={}", pin["commit"].as_str().unwrap_or(""));

    let bundled = Path::new("resources/meem/bundle-info.json");
    if bundled.is_file() {
        let info = read("resources/meem/bundle-info.json").expect("resources/meem/bundle-info.json ليس JSON");
        let (got_version, got_contract) = (info["version"].as_str().unwrap_or("?"), info["contract"].as_u64());
        if got_version != version || got_contract != Some(contract) {
            panic!(
                "الحزمة في resources/meem بالإصدار {got_version} والعقد {got_contract:?}، والمثبَّت في meem-bundle.json \
الإصدار {version} والعقد {contract}. ثبّت الحزمة الجديدة بـ scripts/pin-bundle.sh (وراجع توافق المحرر) أو انسخ الحزمة المثبَّتة."
            );
        }
    } else if std::env::var("PROFILE").as_deref() == Ok("release") && std::env::var_os("MEEM_ALLOW_NO_BUNDLE").is_none() {
        panic!("بناء الإصدار يحتاج حزمة المجمّع في src-tauri/resources/meem: شغّل scripts/prepare-bundle.sh (أو npm run build:app).");
    }
    tauri_build::build()
}
