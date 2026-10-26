# شعارات ميم

منسوخة كما هي من مستودع الموقع (`meemlang/brand/`، الإيداع `520d58e`)؛ مصدرها هناك، ولا تُعدَّل هنا.

| الملف | ما هو | ما يُولَّد منه هنا |
|---|---|---|
| `meem-editor-logo-pen.png` | شعار المحرر (حرف الميم والقلم)، 1024×1024 بخلفية شفافة: الأصل | أيقونة التطبيق: `src-tauri/icons/` و`public/favicon.png` |
| `editor-logo.svg` | تتبُّع آلي للشعار نفسه (VTracer)؛ للمرجع، لا يُولَّد منه شيء | — |
| `language-logo.svg` | شعار اللغة (الميم في سداسي أحمر)، متجه | أيقونة ملفات `.م` (`text-x-meem`): `src-tauri/linux/mime-icons/` |

التوليد: `scripts/gen-icons.sh` (يحتاج `npx tauri icon` وinkscape)، والناتج مودَع في git.
