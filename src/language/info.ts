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
  comment: string;
  indent: { unit: number; tab_width: number };
  string: { quote: string; char_quote: string; escapes: string[] };
  identifier_stop_chars: string;
  keywords: KeywordInfo[];
  compound_keywords: CompoundKeywordInfo[];
  types: { word: string; description: string }[];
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
