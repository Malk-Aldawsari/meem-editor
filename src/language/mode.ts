// التلوين: محلل رموز (StreamLanguage) يُبنى من وصف اللغة، مع وسوم وألوان خاصة بكل فئة.
import { HighlightStyle, StreamLanguage, StringStream, syntaxHighlighting } from "@codemirror/language";
import { Extension, Prec } from "@codemirror/state";
import { Tag } from "@lezer/highlight";
import { LanguageTables } from "./info";

/**
 * فئات الرموز. الاسم نفسه هو اسم العقدة في شجرة الصيغة (يعتمد عليه الاختبار الآلي).
 * البادئة lang ضرورية: StreamLanguage يحجز أسماء قديمة (type, builtin, variable, ...) ويربطها
 * بوسومه هو، فلا تصلها ألواننا لو استعملناها.
 */
export const TOKEN_KINDS = [
  "langKeyword", "langLogicOperator", "langType", "langConstant", "langBuiltin", "langCall", "langDefinition", "langVariable", "langString", "langEscape", "langCharacter", "langNumber", "langComment", "langOperator", "langPunctuation", "langInvalid",
] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

const tags = Object.fromEntries(TOKEN_KINDS.map((k) => [k, Tag.define()])) as Record<TokenKind, Tag>;

export const highlightStyle = HighlightStyle.define([
  { tag: tags.langKeyword, color: "#ff6b6b", fontWeight: "bold" },
  { tag: tags.langLogicOperator, color: "#c586c0", fontWeight: "bold" },
  { tag: tags.langType, color: "#4ec9b0" },
  { tag: tags.langConstant, color: "#569cd6", fontWeight: "bold" },
  { tag: tags.langBuiltin, color: "#ffeb3b", fontWeight: "bold" },
  { tag: tags.langCall, color: "#dcdcaa" },
  { tag: tags.langDefinition, color: "#ffb86c", fontWeight: "bold" },
  { tag: tags.langVariable, color: "#9cdcfe" },
  { tag: tags.langString, color: "#ce9178" },
  { tag: tags.langEscape, color: "#d7ba7d", fontWeight: "bold" },
  { tag: tags.langCharacter, color: "#e8a87c" },
  { tag: tags.langNumber, color: "#b5cea8" },
  { tag: tags.langComment, color: "#6a9955", fontStyle: "italic" },
  { tag: tags.langOperator, color: "#d4a5ff" },
  { tag: tags.langPunctuation, color: "#a0a0a0" },
  { tag: tags.langInvalid, color: "#f44747", textDecoration: "underline wavy" },
]);

interface ModeState {
  inString: boolean;
  /** الاسم التالي هو اسم دالة أو هيكل يُعرَّف الآن. */
  expectDefinition: boolean;
}

const DIGIT = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";

export function buildMode(tables: LanguageTables) {
  const ident = new RegExp(`^${tables.identChars}+`);
  const identChar = new RegExp(tables.identChars);
  const number = new RegExp(`^${DIGIT}+(?:\\.(?!\\.)${DIGIT}*)?`);
  const character = /^'(?:\\.|[^'\\])'/;
  const comment = tables.info.comment;
  const defining = new Set(
    tables.info.keywords.filter((k) => k.kind === "definition").flatMap((k) => [k.word, ...k.aliases]),
  );
  // "غير ذلك": كلمتان بينهما فراغ تُلوَّنان كرمز واحد (وما بعدها، مثل "اذا"، كلمة مفتاحية عادية)
  const compoundPatterns = tables.compounds
    .map((c) => c.words.split(" ").slice(0, 2))
    .filter((parts) => parts.length === 2)
    .map(([first, second]) => new RegExp(`^${first}[ \\t]+${second}(?!${tables.identChars})`));
  // "عام" كلمة مفتاحية فقط في صيغة التصريح:  عام اسم[, اسم]
  const contextualFollow = new RegExp(
    `^[ \\t]+${tables.identChars}+(?:[ \\t]*,[ \\t]*${tables.identChars}+)*[ \\t]*(?:${comment}|$)`,
  );

  const followedByCall = (stream: StringStream) => stream.match(/^[ \t]*\(/, false);

  function word(stream: StringStream, state: ModeState): TokenKind {
    const text = stream.current();
    if (state.expectDefinition) {
      state.expectDefinition = false;
      return "langDefinition";
    }
    if (tables.constants.has(text)) return "langConstant";
    const kw = tables.keywords.get(text);
    if (kw && (!kw.contextual || stream.match(contextualFollow, false))) {
      if (defining.has(text)) state.expectDefinition = true;
      return kw.kind === "logic" ? "langLogicOperator" : "langKeyword";
    }
    const builtin = tables.builtins.get(text);
    if (builtin && (builtin.reserved || followedByCall(stream))) return "langBuiltin";
    if (tables.types.has(text)) return "langType";
    return followedByCall(stream) ? "langCall" : "langVariable";
  }

  return StreamLanguage.define<ModeState>({
    name: "arabic-lang",
    startState: () => ({ inString: false, expectDefinition: false }),
    token(stream, state): TokenKind | null {
      if (stream.sol()) state.inString = false;     // النص لا يمتد عبر الأسطر
      if (state.inString) {
        if (stream.match(/^\\./)) return "langEscape";
        if (stream.eat('"')) {
          state.inString = false;
          return "langString";
        }
        if (!stream.match(/^[^"\\]+/)) stream.next();
        return "langString";
      }
      if (stream.eatSpace()) return null;

      if (stream.match(comment)) {
        stream.skipToEnd();
        return "langComment";
      }
      if (stream.eat('"')) {
        state.inString = true;
        return "langString";
      }
      if (stream.peek() === "'") {
        if (stream.match(character)) return "langCharacter";
        stream.next();
        return "langInvalid";
      }
      if (stream.match(number)) return "langNumber";

      for (const pattern of compoundPatterns) {
        if (stream.match(pattern)) {
          state.expectDefinition = false;
          return "langKeyword";
        }
      }
      for (const op of tables.symbolOperators) {
        if (stream.match(op)) return "langOperator";
      }
      for (const p of tables.info.punctuation) {
        if (stream.match(p)) return "langPunctuation";
      }
      if (stream.match(ident)) return word(stream, state);

      const ch = stream.next();
      return ch && !identChar.test(ch) ? "langInvalid" : null;    // رمز لا تعرفه اللغة (مثل ؛ أو @)
    },
    blankLine(state) {
      state.inString = false;
    },
    copyState: (s) => ({ ...s }),
    tokenTable: tags,
    languageData: { commentTokens: { line: comment } },
  });
}

export function highlighting(): Extension {
  // أولوية قصوى كي لا يستبدل الثيم ألواننا
  return Prec.highest(syntaxHighlighting(highlightStyle));
}
