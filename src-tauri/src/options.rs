//! خيارات تشغيل المجمّع وبنائه: تُكتشف منه (لا قائمة ثابتة في المحرر) من `--list-options --json` حين يعلن الميزة
//! list-options، وإلا من نص مساعدته، ثم يُحسب منها ومن الإعدادات ما يُمرَّر فعلاً عند التشغيل.

use serde::Serialize;
use serde_json::Value;

use crate::settings::Settings;

/// خيارات يديرها المحرر نفسه (الفحص، الإصلاح، وصف اللغة): لا تُعرض تبديلاً ولا تُقبل وسيطاً حراً.
pub const MANAGED: [&str; 11] = [
    "--check", "--stdin", "--json", "--fix", "--overlay", "--version", "--help", "--list-keywords", "--list-types",
    "--list-modules", "--list-module",
];

/// خيارات تطوير: إن وُجدت في المجمّع فهي مفعّلة افتراضياً في وضع «تطوير» ولا تُمرَّر في «نهائي».
/// (اسم هنا لا يعني أن الخيار موجود: لا يُمرَّر إلا ما يعلن عنه المجمّع.)
pub const DEV_ONLY: [&str; 1] = ["--debug-mem"];
/// «تشغيل سريع» (منذ ميم 0.10.0): بلا كاشف الذاكرة. وجوده يعني أن الكاشف افتراضي في `meem برنامج.م`، فلا يفعّل المحرر
/// خيارات التطوير افتراضياً (التشغيل الافتراضي كما يفعله meem). ولا يجتمع مع RELEASE_EXCLUDES.
pub const RELEASE: &str = "--release";
pub const RELEASE_EXCLUDES: [&str; 2] = ["--debug", "--debug-mem"];

/// خيار «محسّن» في نافذة البناء: يُعرض وحده حين يعلن المجمّع الميزة build-opt، لا ضمن قائمة خيارات البناء.
pub const OPTIMIZE: &str = "-O";
pub const OPTIMIZE_FEATURE: &str = "build-opt";
/// منذ 0.6.0 البناء محسَّن افتراضياً (O2) و‎-O‎ بلا أثر: «محسّن» مفعّل افتراضياً، وإلغاؤه يمرّر ‎-O0‎ (الميزة build-o0).
pub const OPTIMIZE_OFF: &str = "-O0";
pub const OPTIMIZE_OFF_FEATURE: &str = "build-o0";
/// تعليمات معالج هذا الجهاز عند البناء (الميزة cpu-native): خيار دائم في الإعدادات، لا في نافذة البناء.
pub const CPU_NATIVE: &str = "--cpu=native";
pub const CPU_NATIVE_FEATURE: &str = "cpu-native";

/// خيارات يضعها المحرر نفسه في مكانها من الأمر (اسم الناتج، وفاصل وسائط البرنامج): لا تُعرض تبديلاً.
const PLACED: [&str; 2] = ["-o", "--"];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CompilerOption {
    pub flag: String,
    pub description: String,
    pub dev_only: bool,
    /// مفعّل ما لم يختر المستخدم غير ذلك: خيارات التطوير، إلا مع مجمّع كاشفه افتراضي (فيه --release).
    pub default_on: bool,
    /// القسم الذي ورد فيه الخيار في نص المساعدة: "run" خيارات التشغيل، "build" خيارات البناء (meem build).
    pub scope: &'static str,
    /// الخيار يأخذ قيمة بعده (--target هدف): لا يُعرض مربّع اختيار.
    pub takes_value: bool,
}

/// قسم نص المساعدة من عنوانه (سطر غير مُزاح ينتهي بنقطتين): البناء، أو ما يديره المحرر (الفحص والأدوات)، وإلا التشغيل.
fn scope_of(heading: &str) -> Option<&'static str> {
    // منذ 0.18 بالإنجليزية: «Build options (with build; ...)»، «Check options (with --check)»، «For tools ...»
    let heading = heading.to_lowercase();
    if heading.starts_with("build") {
        Some("build")
    } else if heading.starts_with("check") || heading.contains("tools") || heading.starts_with("exit codes") || heading.starts_with("usage") {
        None
    } else {
        Some("run")
    }
}

/// يستخرج الخيارات من نص المساعدة: كل سطر يبدأ (بعد مسافة بادئة) بـ `--اسم` ثم وصفه.
pub fn parse_options(usage: &str) -> Vec<CompilerOption> {
    let mut found: Vec<CompilerOption> = Vec::new();
    let mut scope: Option<&'static str> = Some("run");
    for line in usage.lines() {
        let trimmed = line.trim_start();
        if trimmed.len() == line.len() && line.trim_end().ends_with(':') {
            scope = scope_of(line); // عنوان قسم
            continue;
        }
        if !trimmed.starts_with("--") || trimmed.len() == line.len() {
            continue; // سطر الخيار مُزاح؛ ما عداه شرح أو مثال
        }
        let Some(scope) = scope else { continue };
        let mut parts = trimmed.splitn(2, char::is_whitespace);
        let flag = parts.next().unwrap_or("");
        // «--target هدف      وصف»: فراغ واحد ثم اسم القيمة ثم فراغات؛ «--static     وصف»: فراغات ثم الوصف
        let rest = &trimmed[flag.len()..];
        let takes_value = rest.starts_with(' ') && !rest.starts_with("  ") && rest.trim_start().split("  ").count() > 1;
        let valid = flag.len() > 2
            && flag[2..].chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            && flag[2..].starts_with(|c: char| c.is_ascii_lowercase());
        if !valid || MANAGED.contains(&flag) || found.iter().any(|o| o.flag == flag && o.scope == scope) {
            continue;
        }
        found.push(CompilerOption {
            flag: flag.to_string(),
            description: parts.next().unwrap_or("").trim().to_string(),
            dev_only: DEV_ONLY.contains(&flag),
            default_on: DEV_ONLY.contains(&flag),
            scope,
            takes_value,
        });
    }
    with_defaults(found)
}

/// مجمّع فيه --release كاشفه افتراضي: لا خيار مفعّل افتراضياً، فالتشغيل الافتراضي هو `meem برنامج.م` نفسه.
fn with_defaults(mut options: Vec<CompilerOption>) -> Vec<CompilerOption> {
    if options.iter().any(|o| o.flag == RELEASE) {
        for o in &mut options {
            o.default_on = false;
        }
    }
    options
}

/// اسم خيار صالح للتبديل: `--اسم-طويل` بأحرف لاتينية صغيرة (وقد تتبعه قيمة ثابتة: `--cpu=native`)، أو حرف بعد
/// شرطة وقد يتبعه رقم (‎-O‎، ‎-O0‎).
fn valid_flag(flag: &str) -> bool {
    let word = |w: &str| {
        w.starts_with(|c: char| c.is_ascii_lowercase()) && w.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
    };
    match flag.strip_prefix("--") {
        Some(long) => match long.split_once('=') {
            Some((name, value)) => word(name) && word(value),
            None => word(long),
        },
        None => {
            let mut chars = flag.chars();
            chars.next() == Some('-')
                && chars.next().is_some_and(|c| c.is_ascii_alphabetic())
                && matches!(chars.as_str().len(), 0 | 1)
                && chars.all(|c| c.is_ascii_digit())
        }
    }
}

/// الخيارات من خرج `meem --list-options --json` (عقد الأدوات): خيارات التشغيل (scope=run) والبناء (scope=build)
/// وحدها؛ ما عداها (الفحص والأدوات) يديره المحرر. None إن لم يكن الخرج بالشكل المعلن.
pub fn options_from_json(listing: &Value) -> Option<Vec<CompilerOption>> {
    let mut found: Vec<CompilerOption> = Vec::new();
    for entry in listing.get("options")?.as_array()? {
        let flag = entry.get("name")?.as_str()?;
        let scope = match entry.get("scope").and_then(Value::as_str) {
            Some("run") => "run",
            Some("build") => "build",
            _ => continue,
        };
        if !valid_flag(flag) || MANAGED.contains(&flag) || PLACED.contains(&flag) || found.iter().any(|o| o.flag == flag && o.scope == scope) {
            continue;
        }
        let flag_of = |key: &str| entry.get(key).and_then(Value::as_bool).unwrap_or(false);
        found.push(CompilerOption {
            flag: flag.to_string(),
            description: entry.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
            dev_only: DEV_ONLY.contains(&flag),
            default_on: DEV_ONLY.contains(&flag),
            scope,
            // قيمة اختيارية (--emit-ir[=ملف]): الخيار يصلح بلا قيمة فيُعرض تبديلاً
            takes_value: flag_of("takes_value") && !flag_of("value_optional"),
        });
    }
    Some(with_defaults(found))
}

pub fn is_final(settings: &Settings) -> bool {
    settings.run_profile == "final"
}

/// هل الخيار مفعّل؟ اختيار المستخدم الصريح أولاً، وإلا الافتراضي (خيارات التطوير مفعّلة في وضع التطوير).
pub fn enabled(settings: &Settings, option: &CompilerOption) -> bool {
    if option.dev_only && is_final(settings) {
        return false;
    }
    settings.run_flags.get(&option.flag).copied().unwrap_or(option.default_on)
}

/// الخيارات التي تُمرَّر فعلاً: المفعّلة من بين ما يدعمه المجمّع الحالي فقط.
/// و«تشغيل سريع» (--release) يُسقط ما لا يجتمع معه (--debug و--debug-mem): المجمّع يرفض الجمع بينهما.
pub fn effective_flags(settings: &Settings, supported: &[CompilerOption]) -> Vec<String> {
    let flags: Vec<String> =
        supported.iter().filter(|o| o.scope == "run" && enabled(settings, o)).map(|o| o.flag.clone()).collect();
    if flags.iter().any(|f| f == RELEASE) {
        flags.into_iter().filter(|f| !RELEASE_EXCLUDES.contains(&f.as_str())).collect()
    } else {
        flags
    }
}

/// خيارات التشغيل التي تُمرَّر عند بناء ملف تنفيذي: ما فعّله المستخدم صراحةً، بلا خيارات التطوير (كشف الذاكرة
/// لا يدخل ملفاً يُوزَّع).
pub fn build_run_flags(settings: &Settings, supported: &[CompilerOption]) -> Vec<String> {
    supported
        .iter()
        // --release للتشغيل المباشر وحده: البناء بلا كاشف افتراضياً
        .filter(|o| o.scope == "run" && !o.dev_only && o.flag != RELEASE && !o.takes_value && settings.run_flags.get(&o.flag).copied().unwrap_or(false))
        .map(|o| o.flag.clone())
        .collect()
}

/// يقسم الوسائط الحرة عند الفراغات، مع دعم علامات التنصيص لوسيط فيه فراغ.
pub fn split_args(text: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut started = false;
    for ch in text.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => current.push(ch),
            None if ch == '"' || ch == '\'' => {
                quote = Some(ch);
                started = true;
            }
            None if ch.is_whitespace() => {
                if started {
                    args.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            None => {
                current.push(ch);
                started = true;
            }
        }
    }
    if quote.is_some() {
        return Err("Extra arguments: an unclosed quote".into());
    }
    if started {
        args.push(current);
    }
    Ok(args)
}

/// الوسائط الحرة من الإعدادات؛ يرفض ما يغيّر وضع المجمّع من تحت المحرر.
pub fn extra_args(settings: &Settings) -> Result<Vec<String>, String> {
    let args = split_args(&settings.extra_args)?;
    for arg in &args {
        let name = arg.split('=').next().unwrap_or("");
        if MANAGED.contains(&name) {
            return Err(format!(
                "The extra argument '{name}' is managed by the editor itself (check and fix have their own buttons); remove it from the settings"
            ));
        }
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USAGE: &str = "خطأ: يرجى تحديد الملف المصدر. مثال:
  python -m my_compiler الرئيسي.me

Optional options:
  --debug      عرض التفاصيل الكاملة (Traceback) عند حدوث خطأ داخلي
  --wrap-overflow   التفاف ناتج + و - و * عند تجاوز حدود 64 بت
  --strict     معاملة كل تحذير كخطأ يمنع التنفيذ
  --fix        كتابة نسخة من الملف
  --check      فحص الملف
  --json       مع --check أو --list-keywords: خرج منظّم JSON بدل النص

Or with no file:
  python -m my_compiler --list-keywords [--json]
               عرض كلمات اللغة
--not-indented ليس خياراً
  --Bad وليس هذا
  -- ولا هذا";

    fn flags(usage: &str) -> Vec<String> {
        parse_options(usage).into_iter().map(|o| o.flag).collect()
    }

    fn settings(profile: &str, flags: &[(&str, bool)], extra: &str) -> Settings {
        Settings {
            run_profile: profile.into(),
            run_flags: flags.iter().map(|(f, on)| (f.to_string(), *on)).collect(),
            extra_args: extra.into(),
            ..Default::default()
        }
    }

    #[test]
    fn parses_only_real_run_options() {
        assert_eq!(flags(USAGE), ["--debug", "--wrap-overflow", "--strict"]);
        let options = parse_options(USAGE);
        assert_eq!(options[2].description, "معاملة كل تحذير كخطأ يمنع التنفيذ");
        assert!(options.iter().all(|o| !o.dev_only));
        assert!(parse_options("").is_empty());
    }

    #[test]
    fn with_release_the_default_run_is_plain_meem_and_release_drops_the_debug_options() {
        // ميم 0.10.0: الكاشف افتراضي، و--release يلغيه، ولا يجتمع مع --debug ولا --debug-mem
        let listing = serde_json::json!({"options": [
            {"name": "--strict", "scope": "run"}, {"name": "--debug-mem", "scope": "run"},
            {"name": "--debug", "scope": "run"}, {"name": "--release", "scope": "run"},
        ]});
        let supported = options_from_json(&listing).unwrap();
        assert!(supported.iter().all(|o| !o.default_on), "لا خيار مفعّل افتراضياً");
        assert!(effective_flags(&settings("dev", &[], ""), &supported).is_empty(), "التشغيل الافتراضي: meem برنامج.me");
        let fast = settings("dev", &[("--release", true), ("--debug-mem", true), ("--debug", true), ("--strict", true)], "");
        assert_eq!(effective_flags(&fast, &supported), ["--strict", "--release"]);
        assert!(!build_run_flags(&fast, &supported).contains(&"--release".to_string()), "--release للتشغيل المباشر وحده");
        // ومجمّع أقدم بلا --release: --debug-mem مفعّل افتراضياً في التطوير كما كان
        let older = options_from_json(&serde_json::json!({"options": [{"name": "--debug-mem", "scope": "run"}]})).unwrap();
        assert_eq!(effective_flags(&settings("dev", &[], ""), &older), ["--debug-mem"]);
    }

    #[test]
    fn debug_mem_appears_only_when_the_compiler_lists_it() {
        let with = format!("{USAGE}\n  --debug-mem  كشف أخطاء الذاكرة\n");
        let supported = parse_options(&with);
        assert!(supported.iter().any(|o| o.flag == "--debug-mem" && o.dev_only));
        // مفعّل افتراضياً في التطوير، غير مفعّل في النهائي ولو اختاره المستخدم
        assert_eq!(effective_flags(&settings("", &[], ""), &supported), ["--debug-mem"]);
        assert_eq!(effective_flags(&settings("dev", &[], ""), &supported), ["--debug-mem"]);
        assert!(effective_flags(&settings("final", &[("--debug-mem", true)], ""), &supported).is_empty());
        assert!(effective_flags(&settings("dev", &[("--debug-mem", false)], ""), &supported).is_empty());
        // مجمّع لا يعلن عنه: لا يُمرَّر أبداً
        let without = parse_options(USAGE);
        assert!(effective_flags(&settings("dev", &[("--debug-mem", true)], ""), &without).is_empty());
    }

    #[test]
    fn toggles_pass_only_supported_flags() {
        let supported = parse_options(USAGE);
        let s = settings("dev", &[("--strict", true), ("--wrap-overflow", true), ("--gone", true), ("--debug", false)], "");
        assert_eq!(effective_flags(&s, &supported), ["--wrap-overflow", "--strict"]);
        assert!(effective_flags(&settings("final", &[], ""), &supported).is_empty());
    }

    #[test]
    fn splits_and_validates_extra_args() {
        assert_eq!(split_args("  --a   --b=1 \"x y\" 'ملف آخر' ").unwrap(), ["--a", "--b=1", "x y", "ملف آخر"]);
        assert_eq!(split_args("\"\"").unwrap(), [""]);
        assert!(split_args("").unwrap().is_empty());
        assert!(split_args("--a \"مفتوح").is_err());
        assert_eq!(extra_args(&settings("", &[], "--emit-ir --x=2")).unwrap(), ["--emit-ir", "--x=2"]);
        for managed in MANAGED {
            assert!(extra_args(&settings("", &[], &format!("--strict {managed}"))).is_err(), "{managed}");
        }
    }

    #[test]
    fn options_come_from_the_json_listing_by_scope() {
        let listing: Value = serde_json::from_str(r#"{"version": 1, "contract": 1, "options": [
            {"name": "--check", "takes_value": false, "value_optional": false, "scope": "tool", "description": "فحص"},
            {"name": "--json", "takes_value": false, "value_optional": false, "scope": "any", "description": "خرج"},
            {"name": "--overlay", "takes_value": true, "value": "مسار=ملف", "value_optional": false, "scope": "check", "description": "x"},
            {"name": "--strict", "takes_value": false, "value_optional": false, "scope": "run", "description": "كل تحذير خطأ"},
            {"name": "--debug-mem", "takes_value": false, "value_optional": false, "scope": "run", "description": "ذاكرة"},
            {"name": "--emit-ir", "takes_value": true, "value": "ملف", "value_optional": true, "scope": "run", "description": "IR"},
            {"name": "--", "takes_value": true, "value": "وسائط...", "value_optional": false, "scope": "run", "description": "وسائط البرنامج"},
            {"name": "-o", "takes_value": true, "value": "ناتج", "value_optional": false, "scope": "build", "description": "الناتج"},
            {"name": "-O", "takes_value": false, "value_optional": false, "scope": "build", "description": "تحسين أقوى"},
            {"name": "-O0", "takes_value": false, "value_optional": false, "scope": "build", "description": "بلا تحسين"},
            {"name": "--cpu=native", "takes_value": false, "value_optional": false, "scope": "build", "description": "معالج هذا الجهاز"},
            {"name": "--cpu=", "takes_value": false, "scope": "build", "description": "اسم غير صالح"},
            {"name": "-O00", "takes_value": false, "scope": "build", "description": "اسم غير صالح"},
            {"name": "--static", "takes_value": false, "value_optional": false, "scope": "build", "description": "ساكن"},
            {"name": "--target", "takes_value": true, "value": "هدف", "value_optional": false, "scope": "build", "description": "هدف"},
            {"name": "--Bad", "takes_value": false, "scope": "run", "description": "اسم غير صالح"},
            {"name": "--strict", "takes_value": false, "scope": "run", "description": "مكرر"},
            {"name": "--future", "takes_value": false, "scope": "something-new", "description": "نطاق لا يعرفه المحرر"}
        ]}"#).unwrap();
        let all = options_from_json(&listing).unwrap();
        let of = |scope: &str| all.iter().filter(|o| o.scope == scope).map(|o| o.flag.as_str()).collect::<Vec<_>>();
        assert_eq!(of("run"), ["--strict", "--debug-mem", "--emit-ir"]);
        assert_eq!(of("build"), ["-O", "-O0", "--cpu=native", "--static", "--target"]);
        let option = |flag: &str| all.iter().find(|o| o.flag == flag).unwrap();
        assert_eq!(option("--strict").description, "كل تحذير خطأ");
        assert!(option("--debug-mem").dev_only && !option("--strict").dev_only);
        assert!(option("--target").takes_value && !option("--emit-ir").takes_value && !option("-O").takes_value);
        // السلوك نفسه كما مع نص المساعدة: خيار بناء لا يُمرَّر عند التشغيل، وخيار التطوير لا يدخل البناء
        let mut settings = Settings::default();
        settings.run_flags.insert("--static".into(), true);
        settings.run_flags.insert("--strict".into(), true);
        assert_eq!(effective_flags(&settings, &all), ["--strict", "--debug-mem"]);
        assert_eq!(build_run_flags(&settings, &all), ["--strict"]);
        // خرج ليس بالشكل المعلن: None ليرجع المحرر إلى نص المساعدة
        for bad in [r#"{}"#, r#"{"options": 3}"#, r#"{"options": [{"scope": "run"}]}"#, r#"[]"#] {
            assert!(options_from_json(&serde_json::from_str(bad).unwrap()).is_none(), "{bad}");
        }
        assert!(options_from_json(&serde_json::from_str(r#"{"options": []}"#).unwrap()).unwrap().is_empty());
    }

    #[test]
    fn build_options_are_a_separate_section_and_never_run_flags() {
        let usage = "meem — مجمّع
Usage:
  meem build ملف.me [-o ناتج]     بناء ملف تنفيذي

Run options:
  --strict          كل تحذير خطأ
  --debug-mem       كشف أخطاء الذاكرة
  --emit-ir[=ملف]   حفظ IR

Build options (with build; the run options also apply, except --emit-ir with no path):
  -o ناتج           اسم الملف الناتج
  --static          ربط ساكن
  --dynamic         ربط حركي
  --target هدف      بناء لهدف آخر (x86_64-linux-musl)
  --link-arg وسيط   وسيط إضافي للرابط؛ يتكرر
  --json            نتيجة البناء بصيغة JSON

Check options (with --check):
  --json            خرج منظّم
  --quiet           لا يطبع شيئاً

For tools (all of them accept --json):
  meem --list-keywords           كلمات اللغة
";
        let all = parse_options(usage);
        let of = |scope: &str| all.iter().filter(|o| o.scope == scope).map(|o| o.flag.as_str()).collect::<Vec<_>>();
        assert_eq!(of("run"), ["--strict", "--debug-mem"]);
        assert_eq!(of("build"), ["--static", "--dynamic", "--target", "--link-arg"]);
        let value = |flag: &str| all.iter().find(|o| o.flag == flag).unwrap().takes_value;
        assert!(value("--target") && value("--link-arg") && !value("--static") && !value("--strict"));
        // خيارات الفحص والأدوات لا تُعرض أبداً
        assert!(!all.iter().any(|o| o.flag == "--quiet"));
        // ما يُمرَّر عند التشغيل لا يحوي خيار بناء ولو فعّله ملف إعدادات قديم
        let mut settings = Settings::default();
        settings.run_flags.insert("--static".into(), true);
        settings.run_flags.insert("--strict".into(), true);
        assert_eq!(effective_flags(&settings, &all), ["--strict", "--debug-mem"]);
        // وعند البناء: ما فعّله المستخدم صراحةً من خيارات التشغيل، بلا خيارات التطوير
        assert_eq!(build_run_flags(&settings, &all), ["--strict"]);
        // نص مساعدة بلا عناوين أقسام (مجمّع أقدم): كل الخيارات خيارات تشغيل كما كان
        assert!(parse_options("  --strict   كل تحذير خطأ\n").iter().all(|o| o.scope == "run"));
    }
}
