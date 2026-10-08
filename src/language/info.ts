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
}

export interface LanguageInfo {
  version: number;
  features: string[];
  /** امتداد الملف المصدري (في وصف المجمّع الحديث). */
  file_extension?: string;
  comment: string;
  indent: { unit: number; tab_width: number };
  string: { quote: string; char_quote: string; escapes: string[] };
  identifier_stop_chars: string;
  keywords: KeywordInfo[];
  compound_keywords: CompoundKeywordInfo[];
  types: { word: string; description: string }[];
  /** صيغ الأنواع المركبة كما يصفها المجمّع، مثل: قائمة[نوع_العناصر] (قد تغيب في مجمّع قديم). */
  type_forms?: { form: string; example: string }[];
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
  /** كلمات الحلقات التي تفتح كتلة، والكلمة الفاصلة بين متغير الحلقة والمجموعة. */
  loopWords: Set<string>;
  loopSeparators: Set<string>;
  /** الأنواع التي تأخذ وسائط بين قوسين مربعين (من type_forms) ← صيغتها. */
  typeForms: Map<string, string>;
}

function wordsOf(info: LanguageInfo, pick: (k: KeywordInfo) => boolean): Set<string> {
  return new Set(info.keywords.filter(pick).flatMap((k) => [k.word, ...k.aliases]));
}

/**
 * أدوار كلمات التصريح. وصف المجمّع لا يسمّي الدور، لكنه يعطي لكل كلمة مثالاً على صيغتها في وصفها
 * (description)، فنقرأ الدور من شكل المثال بدل كتابة الكلمات هنا:
 *   استورد "مسار"            ← استيراد (كلمة غير سياقية يليها نص في مثالها)
 *   خاص داله ...              ← سياقية تسبق كلمة تعريف أو تصريح
 *   استورد مكتبه باسم م       ← سياقية داخل مثال يبدأ بكلمة الاستيراد
 *   عام الاسم, الاسم          ← ما عدا ذلك: سياقية تليها قائمة أسماء
 */
function declarationRoles(info: LanguageInfo) {
  const declarations = info.keywords.filter((k) => k.kind === "declaration");
  /** أمثلة الكلمة: مقاطع وصفها (يفصلها فراغان فأكثر) التي تظهر فيها الكلمة، مقطّعة عند الفراغ. */
  const examples = (k: KeywordInfo) =>
    k.description.split(/\s{2,}/).map((chunk) => chunk.trim().split(/\s+/)).filter((tokens) => tokens.includes(k.word));
  const names = (list: KeywordInfo[]) => new Set(list.flatMap((k) => [k.word, ...k.aliases]));

  const plain = declarations.filter((k) => !k.contextual);
  const imports = plain.filter((k) => examples(k).some((t) => t[0] === k.word && t[1]?.startsWith(info.string.quote)));
  const importWords = names(imports);
  const constWords = names(plain.filter((k) => !imports.includes(k)));
  const definitionWords = wordsOf(info, (k) => k.kind === "definition");

  const contextual = declarations.filter((k) => k.contextual);
  const modifiers = contextual.filter((k) =>
    examples(k).some((t) => t[0] === k.word && (definitionWords.has(t[1]) || constWords.has(t[1]))));
  const aliases = contextual.filter((k) =>
    !modifiers.includes(k) && examples(k).some((t) => importWords.has(t[0]) && t.indexOf(k.word) > 0));
  return {
    importWords, constWords,
    modifierWords: names(modifiers),
    aliasWords: names(aliases),
    globalWords: names(contextual.filter((k) => !modifiers.includes(k) && !aliases.includes(k))),
  };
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
    definitionWords: wordsOf(info, (k) => k.kind === "definition"),
    ...declarationRoles(info),
    loopWords: wordsOf(info, (k) => k.kind === "loop" && k.opens_block),
    loopSeparators: wordsOf(info, (k) => k.kind === "loop" && !k.opens_block),
    typeForms: new Map((info.type_forms ?? []).map((f) => [f.form.split("[")[0].trim(), f.form])),
  };
}

/** وصف فارغ يُستخدم إلى أن يصل وصف المجمّع (أو إن تعذّر): نصوص وأعداد وتعليقات فقط. */
export const EMPTY_LANGUAGE: LanguageInfo = {
  version: 0,
  features: [],
  comment: "#",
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
