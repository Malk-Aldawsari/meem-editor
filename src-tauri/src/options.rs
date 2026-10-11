//! خيارات تشغيل المجمّع: تُكتشف من نص مساعدته (لا قائمة ثابتة في المحرر)، ثم يُحسب منها ومن
//! الإعدادات ما يُمرَّر فعلاً عند التشغيل.

use serde::Serialize;

use crate::settings::Settings;

/// خيارات يديرها المحرر نفسه (الفحص، الإصلاح، وصف اللغة): لا تُعرض تبديلاً ولا تُقبل وسيطاً حراً.
pub const MANAGED: [&str; 11] = [
    "--check", "--stdin", "--json", "--fix", "--overlay", "--version", "--help", "--list-keywords", "--list-types",
    "--list-modules", "--list-module",
];

/// خيارات تطوير: إن وُجدت في المجمّع فهي مفعّلة افتراضياً في وضع «تطوير» ولا تُمرَّر في «نهائي».
/// (اسم هنا لا يعني أن الخيار موجود: لا يُمرَّر إلا ما يعلن عنه المجمّع.)
pub const DEV_ONLY: [&str; 1] = ["--debug-mem"];

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CompilerOption {
    pub flag: String,
    pub description: String,
    pub dev_only: bool,
    /// القسم الذي ورد فيه الخيار في نص المساعدة: "run" خيارات التشغيل، "build" خيارات البناء (meem build).
    pub scope: &'static str,
    /// الخيار يأخذ قيمة بعده (--target هدف): لا يُعرض مربّع اختيار.
    pub takes_value: bool,
}

/// قسم نص المساعدة من عنوانه (سطر غير مُزاح ينتهي بنقطتين): البناء، أو ما يديره المحرر (الفحص والأدوات)، وإلا التشغيل.
fn scope_of(heading: &str) -> Option<&'static str> {
    if heading.contains("البناء") || heading.contains("build") {
        Some("build")
    } else if heading.contains("الفحص") || heading.contains("للأدوات") {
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
            scope,
            takes_value,
        });
    }
    found
}

pub fn is_final(settings: &Settings) -> bool {
    settings.run_profile == "final"
}

/// هل الخيار مفعّل؟ اختيار المستخدم الصريح أولاً، وإلا الافتراضي (خيارات التطوير مفعّلة في وضع التطوير).
pub fn enabled(settings: &Settings, option: &CompilerOption) -> bool {
    if option.dev_only && is_final(settings) {
        return false;
    }
    settings.run_flags.get(&option.flag).copied().unwrap_or(option.dev_only)
}

/// الخيارات التي تُمرَّر فعلاً: المفعّلة من بين ما يدعمه المجمّع الحالي فقط.
pub fn effective_flags(settings: &Settings, supported: &[CompilerOption]) -> Vec<String> {
    supported.iter().filter(|o| o.scope == "run" && enabled(settings, o)).map(|o| o.flag.clone()).collect()
}

/// خيارات التشغيل التي تُمرَّر عند بناء ملف تنفيذي: ما فعّله المستخدم صراحةً، بلا خيارات التطوير (كشف الذاكرة
/// لا يدخل ملفاً يُوزَّع).
pub fn build_run_flags(settings: &Settings, supported: &[CompilerOption]) -> Vec<String> {
    supported
        .iter()
        .filter(|o| o.scope == "run" && !o.dev_only && !o.takes_value && settings.run_flags.get(&o.flag).copied().unwrap_or(false))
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
        return Err("الوسائط الإضافية: علامة تنصيص غير مغلقة".into());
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
                "الوسيط الإضافي '{name}' يديره المحرر نفسه (الفحص والإصلاح لهما أزرارهما)؛ احذفه من الإعدادات"
            ));
        }
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USAGE: &str = "خطأ: يرجى تحديد الملف المصدر. مثال:
  python -m my_compiler الرئيسي.م

خيارات اختيارية:
  --debug      عرض التفاصيل الكاملة (Traceback) عند حدوث خطأ داخلي
  --wrap-overflow   التفاف ناتج + و - و * عند تجاوز حدود 64 بت
  --strict     معاملة كل تحذير كخطأ يمنع التنفيذ
  --fix        كتابة نسخة من الملف
  --check      فحص الملف
  --json       مع --check أو --list-keywords: خرج منظّم JSON بدل النص

أو بلا ملف:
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
    fn build_options_are_a_separate_section_and_never_run_flags() {
        let usage = "meem — مجمّع
الاستعمال:
  meem build ملف.م [-o ناتج]     بناء ملف تنفيذي

خيارات التشغيل:
  --strict          كل تحذير خطأ
  --debug-mem       كشف أخطاء الذاكرة
  --emit-ir[=ملف]   حفظ IR

خيارات البناء (مع build، ومعها خيارات التشغيل عدا --emit-ir بلا مسار):
  -o ناتج           اسم الملف الناتج
  --static          ربط ساكن
  --dynamic         ربط حركي
  --target هدف      بناء لهدف آخر (x86_64-linux-musl)
  --link-arg وسيط   وسيط إضافي للرابط؛ يتكرر
  --json            نتيجة البناء بصيغة JSON

خيارات الفحص (مع --check):
  --json            خرج منظّم
  --quiet           لا يطبع شيئاً

للأدوات (كلها تقبل --json):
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
