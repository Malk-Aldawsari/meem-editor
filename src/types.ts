export const SOURCE_EXT = ".me";

/** ملف في قائمة المشروع (الاسم فقط؛ المحتوى يُقرأ عند الفتح). */
export interface FileEntry {
  name: string;
  has_input: boolean;
}

/** ملف مفتوح في المحرر. */
export interface Doc {
  name: string;
  content: string;
  /** المحتوى عند آخر تحميل أو حفظ؛ اختلافه عن content يعني «غير محفوظ». */
  saved: string;
  /** بصمة ما على القرص عند آخر تحميل/حفظ؛ null لملف جديد لم يُحفظ بعد. */
  stamp: string | null;
  /** المستخدم وافق على استبدال ملف موجود بهذا الاسم عند أول حفظ. */
  replaceExisting: boolean;
  /** «الإدخال الجاهز» الذي يُكتب إلى stdin عند بدء التشغيل (من ملف اسم.in إن وُجد). */
  input: string;
  savedInput: string;
  /** يزداد عند إعادة تحميل المحتوى من القرص، فيُعاد إنشاء المحرر بسجل تراجع جديد. */
  revision: number;
  /** الملف حُذف من القرص (من خارج المحرر) والتبويب ما زال مفتوحاً بمحتواه؛ الحفظ يعيد إنشاءه. */
  missing?: boolean;
  /** ملف من خارج المشروع يُعرض للقراءة فقط (المكتبة القياسية): مساره الكامل. لا يُحفظ ولا يُفحص ولا يُشغَّل. */
  readOnly?: { path: string };
}

/** بادئة اسم التبويب لملف من المكتبة القياسية (ليس اسماً في المشروع). */
export const STDLIB_PREFIX = "<stdlib>/";
export const isStdlibName = (name: string | null | undefined): boolean => Boolean(name?.startsWith(STDLIB_PREFIX));

/** نسخة استعادة لملف لم يُحفظ (من تشغيل انتهى على نحو غير متوقع)، بلا محتواها. */
export interface RecoveryEntry {
  name: string;
  saved_at_text: string;
  bytes: number;
  /** في النسخة «إدخال جاهز» (ملف .in) معدّل غير محفوظ. */
  has_input: boolean;
  /** الملف ما زال على القرص. */
  exists: boolean;
}

/** ما يُحفظ لكل مشروع في إعدادات المحرر. */
export interface ProjectState {
  /** الملف الرئيسي للبرنامج: ما يشغّله زر التشغيل ولو كان المعروض ملفاً آخر. */
  main_file: string | null;
  /** المجلدات المفتوحة في شجرة الملفات، وهل تُعرض الملفات المخفية. */
  expanded: string[];
  show_hidden: boolean;
}

export interface Settings {
  project_dir: string | null;
  /** «مجمّع مخصص» يستبدل المضمَّن (للتطوير)؛ null = المضمَّن. */
  meem_path: string | null;
  /** اختيار المستخدم الصريح لكل خيار تشغيل (--strict ...)؛ ما لم يُذكر يأخذ افتراضه. */
  run_flags: Record<string, boolean>;
  /** وسائط إضافية حرة تُلحق بأمر التشغيل. */
  extra_args: string;
  /** "dev" تطوير (الافتراضي) أو "final" نهائي (بلا خيارات التطوير). */
  run_profile: string;
  /** صدفة الطرفية؛ null = $SHELL. */
  shell: string | null;
  /** خط الطرفية (سلسلة خطوط CSS) وحجمه بالبكسل؛ null و0 = الافتراضي. */
  terminal_font: string | null;
  terminal_font_size: number;
  /** ارتفاع لوحة الطرفية بالبكسل (0 = الافتراضي)، وهل هي مخفية. */
  terminal_height: number;
  terminal_hidden: boolean;
  /** جهة واجهة اللوحة: "rtl" من اليمين (الافتراضي) أو "ltr". */
  terminal_side: string;
  /** حالة كل مشروع فُتح، بمسار مجلده. */
  projects?: Record<string, ProjectState>;
}

/** خيار تشغيل يعلن عنه المجمّع الحالي في نص مساعدته. */
export interface CompilerOption {
  flag: string;
  description: string;
  /** خيار تطوير: مفعّل افتراضياً في وضع «تطوير» ولا يُمرَّر في «نهائي». */
  dev_only: boolean;
  /** مفعّل ما لم يختر المستخدم غير ذلك (خيارات التطوير، إلا مع مجمّع كاشفه افتراضي: فيه --release). */
  default_on: boolean;
  /** القسم في مساعدة المجمّع: "run" خيارات التشغيل، "build" خيارات meem build. */
  scope: string;
  takes_value: boolean;
}

export interface RunOptions {
  options: CompilerOption[];
  /** خيارات البناء التي لا تأخذ قيمة (تُعرض في نافذة «بناء»). */
  build_options: CompilerOption[];
  effective: string[];
  /** وصف خيار «محسّن» (‎-O‎) إن أعلن المجمّع الميزة build-opt، وإلا null. */
  optimize?: string | null;
  /** «محسّن» مفعّل افتراضياً وإلغاؤه يمرّر ‎-O0‎ (build-o0)؛ وإلا تفعيله يمرّر ‎-O‎ (build-opt). */
  optimize_default?: boolean;
  /** وصف ‎--cpu=native‎ إن أعلنه المجمّع، وإلا null. */
  cpu_native?: string | null;
  /** مصدر الخيارات: "list-options" (meem --list-options --json) أو "help" (محلل نص المساعدة). */
  source?: string;
}

/** ناتج «إصلاح الصيغة القديمة» (المجمّع --fix على نسخة مؤقتة). */
export interface FixResult {
  fixed: string | null;
  report: string;
  code: number | null;
}


/** المجمّع كما وجده المحرر: أين هو، إصداره، وهل يوافق عقد أدواته المحرر. */
export interface EnvInfo {
  /** الفحص ما زال جارياً في الخلفية (بقية الحقول لم تُملأ بعد). */
  checking: boolean;
  meem: string;
  /** مجلد المنفِّذ (يُضاف إلى PATH الطرفيات). */
  dir: string;
  /** "bundled" المضمَّن في المحرر، "custom" مجمّع مخصص من الإعدادات. */
  source: string;
  /** من أين الحزمة المضمَّنة: "resources" (تطبيق مثبَّت)، "env" (MEEM_BUNDLE)، "pinned" (‎../.bundles‎). */
  origin: string;
  version: string;
  /** رقم البناء (0.4.0+583fb05) وإيداعه إن ذكرهما المجمّع. */
  build: string;
  commit: string;
  /** إصدار الحزمة التي بُني عليها المحرر، وسطر نجاح الفحص الذاتي. */
  pinned_version: string;
  self_test: string;
  contract: number | null;
  supported_contract: number;
  python: string;
  llvmlite: string;
  /** المجمّع موجود، عقده يوافق المحرر، وفحصه الذاتي نجح. */
  ok: boolean;
  /** المنفِّذ غير موجود أصلاً. */
  missing: boolean;
  error: string | null;
}

/** ما تعرضه نافذة «حول». */
export interface About {
  editor_version: string;
  compiler: EnvInfo;
  /** bundle-info.json من مجلد المجمّع: الإصدار، الإيداع، المنصة، تاريخ البناء. */
  bundle: Record<string, unknown> | null;
  /** نص NOTICE الذي تسلّمه حزمة المجمّع، وأسماء ملفات الرخص بجواره. */
  notice: string | null;
  licenses: string[];
  /** نص رخصة ميم العربي (LICENSE في الحزمة المضمَّنة)، يشمل المحرر والمجمّع. */
  license: string | null;
}

export interface LoadedFile {
  content: string;
  stamp: string;
  input: string | null;
}

export interface SaveResult {
  status: "saved" | "conflict" | "exists";
  stamp: string;
}

export interface RunStatus {
  /** idle لم يُشغَّل شيء، running برنامج يعمل في الطرفية، finished عاد سطر الصدفة، failed تعذّر البدء. */
  kind: "idle" | "running" | "finished" | "failed";
  label: string;
}

export function isDirty(doc: Doc): boolean {
  // ملف للقراءة فقط (المكتبة القياسية) لا يُحفظ أبداً، فلا يكون «غير محفوظ» (stamp فيه null لأنه ليس في المشروع)
  if (doc.readOnly) return false;
  return doc.stamp === null || doc.content !== doc.saved;
}
