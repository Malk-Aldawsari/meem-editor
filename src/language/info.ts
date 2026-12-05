// وصف اللغة كما يطبعه المجمّع:  python -m my_compiler --list-keywords --json
// المحرر لا يحتفظ بقوائم كلمات خاصة به؛ كل ما في هذا المجلد يُبنى من هذا الوصف.

export interface KeywordInfo {
  word: string;
  aliases: string[];
  kind: "control" | "loop" | "definition" | "declaration" | "jump" | "logic";
  description: string;
  opens_block: boolean;
  /** تبقى اسماً عادياً خارج صيغتها (مثل: عام = 2024). */
  contextual: boolean;
  /** دور الكلمة باسم ثابت من عقد الأدوات (import، alias، private_modifier، function_definition ...). */
  role?: string;
}

export interface CompoundKeywordInfo {
  words: string;
  kind: string;
  description: string;
  opens_block: boolean;
  dedent: boolean;
}

export interface BuiltinInfo {
  name: string;
  aliases: string[];
  usage: string;
  summary: string;
  min_args: number;
  max_args: number | null;
  returns: string | null;
  /** اسم محجوز: لا يصلح اسماً لمتغير، ويُلوَّن كدالة مدمجة أينما ظهر. */
  reserved: boolean;
  loop_only: boolean;
  /** مواضع الوسائط التي هي أنواع (احجز(نوع، عدد)) — منذ 0.18. */
  type_args?: number[];
}

export interface LanguageInfo {
  version: number;
  features: string[];
  /** امتداد الملف المصدري (في وصف المجمّع الحديث). */
  file_extension?: string;
  comment: string;
  /** تعليق الكتلة (منذ 0.18.1): open و close متداخلان، و«#!» في أول سطر الملف سطر تنفيذ لا شيفرة. */
  block_comment?: { open: string; close: string; nested: boolean; shebang?: string };
  indent: { unit: number; tab_width: number };
  /** escapes: الحرف بعد «\\» (n، t، r ...)؛ numeric_escapes (منذ 0.8.0): عدد الأرقام الست عشرية بعد \\x و\\u. */
  string: { quote: string; char_quote: string; escapes: string[]; numeric_escapes?: Record<string, number> };
  identifier_stop_chars: string;
  keywords: KeywordInfo[];
  compound_keywords: CompoundKeywordInfo[];
  types: { word: string; description: string }[];
  /** صيغ الأنواع المركبة كما يصفها المجمّع، مثل: قائمة[نوع_العناصر] (قد تغيب في مجمّع قديم). */
  type_forms?: { form: string; example: string }[];
  /** أنواع تواقيع الدوال الخارجية (خارجي) وما يقابلها في C؛ بعضها لا يُكتب إلا هناك. */
  extern_types?: { word: string; c_type: string }[];
  /** رقم عقد الأدوات عند المجمّع. */
  contract?: number;
  constants: { word: string; type: string; description: string }[];
  builtins: BuiltinInfo[];
  operators: { symbol: string; kind: string; description: string }[];
  punctuation: string[];
}

const escapeForClass = (chars: string) => chars.replace(/[\\\]^-]/g, "\\$&");

/** جداول بحث سريعة مشتقة من الوصف، يشترك فيها التلوين والإكمال والتلميحات. */
export interface LanguageTables {
  info: LanguageInfo;
  keywords: Map<string, KeywordInfo>;
  types: Map<string, string>;
  constants: Map<string, string>;
  builtins: Map<string, BuiltinInfo>;
  /** المعاملات الرمزية (غير الكلمات) الأطول أولاً. */
  symbolOperators: string[];
  /** أول كلمة في الكلمات المركبة ← بقية الكلمات المحتملة (الأطول أولاً). */
  compounds: CompoundKeywordInfo[];
  /** نمط الاسم: يمتد حتى فراغ أو أحد أحرف نهاية الاسم. */
  identChars: string;
  indentUnit: number;
  /** كلمات التعريف (دالة، هيكل): الاسم الذي يليها يُعرَّف الآن. */
  definitionWords: Set<string>;
  /** كلمات تسبق تصريحاً (مثل ثابت): ما بعدها ما زال بداية جملة. */
  constWords: Set<string>;
  /** كلمة التصريح السياقية التي تليها قائمة أسماء (مثل عام). */
  globalWords: Set<string>;
  /** كلمة الاستيراد، والكلمة السياقية التي تسمّي الوحدة بعدها (باسم)، والسياقية التي تسبق تعريفاً (خاص). */
  importWords: Set<string>;
  aliasWords: Set<string>;
  modifierWords: Set<string>;
  /** كلمة تعريف الهيكل (يتبع اسمَه جسم من الحقول)، وكلمة تصريح الدالة الخارجية (تسبق تعريف دالة بلا جسم). */
  structWords: Set<string>;
  /** كلمة تعريف الدالة: في موضع النوع يليها قوس فهي نوع دالة  داله(عدد) عدد. */
  functionWords: Set<string>;
  /** منذ 0.7.0، كلمات سياقية كل منها مفتاحية في صيغتها وحدها:
   *  تعداد اسم:  (enum_definition)،  اخطاء:  (error_set)،  هيكل_سي اسم:  (c_struct_definition، جسمه حقول)،
   *  معبّأ بين هيكل_سي واسمه (packed_modifier)،  بلا_فحص قبل تعبير (unchecked)،  بلا_افتراضي وحدها في سطرها (no_default). */
  enumWords: Set<string>;
  errorSetWords: Set<string>;
  cStructWords: Set<string>;
  packedWords: Set<string>;
  uncheckedWords: Set<string>;
  noDefaultWords: Set<string>;
  externWords: Set<string>;
  /** أنواع تواقيع «خارجي» ← نوع C المقابل. */
  externTypes: Map<string, string>;
  /** كلمات الحلقات التي تفتح كتلة، والكلمة الفاصلة بين متغير الحلقة والمجموعة. */
  loopWords: Set<string>;
  loopSeparators: Set<string>;
  /** الأنواع التي تأخذ وسائط بين قوسين مربعين (من type_forms) ← صيغتها. */
  typeForms: Map<string, string>;
}

function wordsOf(info: LanguageInfo, pick: (k: KeywordInfo) => boolean): Set<string> {
  return new Set(info.keywords.filter(pick).flatMap((k) => [k.word, ...k.aliases]));
}

/** كلمات دور معيّن (حقل role في وصف المجمّع، من عقد الأدوات) مع مرادفاتها. */
function withRole(info: LanguageInfo, ...roles: string[]): Set<string> {
  return wordsOf(info, (k) => k.role !== undefined && roles.includes(k.role));
}

export function buildTables(info: LanguageInfo): LanguageTables {
  const keywords = new Map<string, KeywordInfo>();
  for (const kw of info.keywords) {
    keywords.set(kw.word, kw);
    for (const alias of kw.aliases) keywords.set(alias, kw);
  }
  const builtins = new Map<string, BuiltinInfo>();
  for (const b of info.builtins) {
    builtins.set(b.name, b);
    for (const alias of b.aliases) builtins.set(alias, b);
  }
  const isWord = (s: string) => /^[^\s!-/:-@[-^`{-~]+$/.test(s);
  return {
    info,
    keywords,
    types: new Map(info.types.map((t) => [t.word, t.description])),
    constants: new Map(info.constants.map((c) => [c.word, c.description])),
    builtins,
    symbolOperators: info.operators.map((o) => o.symbol).filter((s) => !isWord(s)).sort((a, b) => b.length - a.length),
    compounds: [...info.compound_keywords].sort((a, b) => b.words.length - a.words.length),
    identChars: `[^\\s${escapeForClass(info.identifier_stop_chars)}]`,
    indentUnit: info.indent.unit,
    definitionWords: withRole(info, "function_definition", "struct_definition", "c_struct_definition", "enum_definition"),
    constWords: withRole(info, "constant_declaration"),
    globalWords: withRole(info, "global_declaration"),
    importWords: withRole(info, "import"),
    aliasWords: withRole(info, "alias"),
    modifierWords: withRole(info, "private_modifier"),
    structWords: withRole(info, "struct_definition", "c_struct_definition"),
    functionWords: withRole(info, "function_definition"),
    enumWords: withRole(info, "enum_definition"),
    errorSetWords: withRole(info, "error_set"),
    cStructWords: withRole(info, "c_struct_definition"),
    packedWords: withRole(info, "packed_modifier"),
    uncheckedWords: withRole(info, "unchecked"),
    noDefaultWords: withRole(info, "no_default"),
    externWords: withRole(info, "extern_declaration"),
    externTypes: new Map((info.extern_types ?? []).map((t) => [t.word, t.c_type])),
    loopWords: withRole(info, "for"),
    loopSeparators: withRole(info, "for_in"),
    typeForms: new Map((info.type_forms ?? []).map((f) => [f.form.split("[")[0].trim(), f.form])),
  };
}

/**
 * اسما نوع العدد الصحيح والكسر الشائعين، لمن يكتب شيفرة نيابة عن المستخدم (القوالب): «عدد» و«كسر» إن وصفهما المجمّع
 * (حتى 0.11)، وإلا النوعان اللذان يصفهما «الحرفي» (منذ 0.12: عدد64 «نوع العدد الصحيح الحرفي» وكسر64 «نوع الكسر الحرفي»).
 * null حين لا يُعرف أيهما (وصف بلا أنواع).
 */
export function commonTypes(tables: Pick<LanguageTables, "types">): { int: string | null; float: string | null } {
  const byDescription = (needle: string) => [...tables.types].find(([, d]) => d.includes(needle))?.[0] ?? null;
  // منذ 0.18: i64 «the type of an integer literal» وf64 «the type of a fraction literal»
  return { int: byDescription("integer literal"), float: byDescription("fraction literal") };
}

/** وصف فارغ يُستخدم إلى أن يصل وصف المجمّع (أو إن تعذّر): نصوص وأعداد وتعليقات فقط. */
export const EMPTY_LANGUAGE: LanguageInfo = {
  version: 0,
  features: [],
  comment: "//",
  indent: { unit: 4, tab_width: 4 },
  string: { quote: '"', char_quote: "'", escapes: [] },
  identifier_stop_chars: "!\"#$%&'()*+,-./:;<=>?@[\\]^{|}~،؛؟",
  keywords: [],
  compound_keywords: [],
  types: [],
  constants: [],
  builtins: [],
  operators: [],
  punctuation: [],
};
