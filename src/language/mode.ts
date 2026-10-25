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
  "langKeyword", "langLogicOperator", "langType", "langConstant", "langBuiltin", "langCall", "langDefinition", "langVariable", "langField", "langModule", "langString", "langEscape", "langCharacter", "langNumber", "langComment", "langOperator", "langPunctuation", "langInvalid",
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
  { tag: tags.langField, color: "#f29fc5" },
  { tag: tags.langModule, color: "#7ee0a1", fontStyle: "italic" },
  { tag: tags.langString, color: "#ce9178" },
  { tag: tags.langEscape, color: "#d7ba7d", fontWeight: "bold" },
  { tag: tags.langCharacter, color: "#e8a87c" },
  { tag: tags.langNumber, color: "#b5cea8" },
  { tag: tags.langComment, color: "#6a9955", fontStyle: "italic" },
  { tag: tags.langOperator, color: "#d4a5ff" },
  { tag: tags.langPunctuation, color: "#a0a0a0" },
  { tag: tags.langInvalid, color: "#f44747", textDecoration: "underline wavy" },
]);

/**
 * قوس مفتوح في السطر الحالي:
 *   call   قوسا استدعاء أو تجميع: «اسم =» بداخلهما اسم حقل (إنشاء هيكل بالأسماء)
 *   params معاملات تعريف دالة: اسم ثم نوع
 *   type   وسائط نوع: قائمة[عدد] — كل اسم بداخلها نوع؛ ومعاملات نوع دالة: داله(عدد, نص) — وبعد غلقها نوع الإرجاع
 *   other  فهرسة أو قائمة أو قاموس
 */
type BracketKind = "call" | "params" | "type" | "functype" | "other";

interface ModeState {
  inString: boolean;
  /** الاسم التالي هو اسم دالة أو هيكل يُعرَّف الآن؛ definesStruct: هيكل (يتبعه جسم من الحقول). */
  expectDefinition: boolean;
  definesStruct: boolean;
  /** الاسم التالي نوع (بعد اسم متغير أو معامل أو حقل، أو نوع إرجاع الدالة). */
  expectType: boolean;
  /** القوس المربع التالي يفتح وسائط نوع لا فهرسة. */
  typeArgsNext: boolean;
  /** القوس التالي يفتح معاملات نوع دالة (داله(...) في موضع النوع). */
  funcTypeNext: boolean;
  /** القوس التالي يفتح معاملات الدالة التي تُعرَّف في هذا السطر. */
  paramsNext: boolean;
  /** الاسم التالي في قوسي المعاملات اسم معامل. */
  expectParam: boolean;
  /** ما زلنا في بداية الجملة (لم يأتِ رمز بعد، أو بعد كلمة تصريح مثل ثابت). */
  atStart: boolean;
  /** الرمز السابق نقطة: الاسم التالي حقل. */
  afterDot: boolean;
  /** آخر رمز ترقيم ('(' أو ',' ...) إن كان هو الرمز السابق مباشرة. */
  prev: string;
  brackets: BracketKind[];
  /** إزاحة سطر «هيكل الاسم:» الذي نحن داخل جسمه؛ -1 خارج أي هيكل. */
  structIndent: number;
  /** السطر الحالي حقل في جسم هيكل. */
  inStructBody: boolean;
  /** سطر استيراد: 1 ننتظر اسم الوحدة أو مسارها، 2 جاء الاسم (قد تليه «باسم»)، 3 ننتظر الاسم البديل. */
  importStage: 0 | 1 | 2 | 3;
  /** أسماء الوحدات المستوردة حتى هذا السطر (الاستيراد في أول الملف، فتُعرف قبل استعمالها). */
  modules: string[];
  /** الرمز السابق اسم وحدة؛ وبعد نقطتها يأتي عضو من الوحدة لا حقل. */
  modulePending: boolean;
  afterModuleDot: boolean;
}

const DIGIT = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function buildMode(tables: LanguageTables) {
  const ident = new RegExp(`^${tables.identChars}+`);
  const identChar = new RegExp(tables.identChars);
  const number = new RegExp(`^${DIGIT}+(?:\\.(?!\\.)${DIGIT}*)?`);
  // الصيغ داخل النص والرمز من وصف المجمّع: \n \t ... و(منذ 0.8.0) \xHH و\uHHHH. وصف بلا صيغ (مجمّع لم يصل بعد):
  // كل «\» وحرف صيغة، كما كان. ما سواها من «\» وحرف يبقى نصاً كما كُتب (عقد الأدوات).
  const { escapes, numeric_escapes: numeric = {} } = tables.info.string;
  const escapeBody = escapes.length === 0 ? "." : [
    `[${escapes.map((c) => c.replace(/[\]\\^-]/g, "\\$&")).join("")}]`,
    ...Object.entries(numeric).map(([letter, digits]) => `${escapeRegExp(letter)}[0-9A-Fa-f]{${digits}}`),
  ].join("|");
  const escape = new RegExp(`^\\\\(?:${escapeBody})`);
  const character = new RegExp(`^'(?:\\\\(?:${escapeBody})|[^'\\\\])'`);
  const comment = tables.info.comment;
  const blankOrComment = new RegExp(`^[ \\t]*(?:${escapeRegExp(comment)}|$)`);
  // "غير ذلك": كلمتان بينهما فراغ تُلوَّنان كرمز واحد (وما بعدها، مثل "اذا"، كلمة مفتاحية عادية)
  const compoundPatterns = tables.compounds
    .map((c) => c.words.split(" ").slice(0, 2))
    .filter((parts) => parts.length === 2)
    .map(([first, second]) => new RegExp(`^${first}[ \\t]+${second}(?!${tables.identChars})`));
  // "عام" كلمة مفتاحية فقط في صيغة التصريح:  عام اسم[, اسم]
  const contextualFollow = new RegExp(
    `^[ \\t]+${tables.identChars}+(?:[ \\t]*,[ \\t]*${tables.identChars}+)*[ \\t]*(?:${comment}|$)`,
  );
  const nextWord = new RegExp(`^[ \\t]+(${tables.identChars}+)`);
  // الاسم التالي، وقد تسبقه «!» (نوع إرجاع دالة قد تفشل:  م !عدد)
  const nextTypeWord = new RegExp(`^[ \\t]+!?(${tables.identChars}+)`);
  const startsIdent = new RegExp(`^[ \\t]+(?:${tables.identChars}|\\()`);
  const nameThenColon = new RegExp(`^[ \\t]+${tables.identChars}+[ \\t]*:`);
  // هيكل_سي [معبّأ] اسم:
  const packed = [...tables.packedWords].map(escapeRegExp).join("|");
  const cStructFollow = new RegExp(`^[ \\t]+(?:(?:${packed || "(?!)"})[ \\t]+)?${tables.identChars}+[ \\t]*:`);
  const restIsBlank = new RegExp(`^[ \\t]*(?:${escapeRegExp(comment)}|$)`);
  const startsNumber = new RegExp(`^${DIGIT}`);

  const followedByCall = (stream: StringStream) => stream.match(/^[ \t]*\(/, false);
  const followedByTypeArgs = (stream: StringStream) => stream.match(/^[ \t]*\[/, false);
  const followedByAssign = (stream: StringStream) => stream.match(/^[ \t]*=(?!=)/, false);
  /** هل يلي الاسمَ اسمٌ آخر (لا عدد ولا كلمة مفتاحية)؟ هذا شكل التصريح: «اسم نوع». */
  const followedByType = (stream: StringStream): boolean => {
    const m = stream.match(nextTypeWord, false) as RegExpMatchArray | null;
    if (!m || startsNumber.test(m[1])) return false;
    const kw = tables.keywords.get(m[1]);
    // كلمة هي نوع أيضاً (خطأ)، أو كلمة الدالة يليها قوس (نوع دالة: ف داله(عدد) عدد)
    if (kw && tables.types.has(m[1])) return true;
    if (kw && tables.functionWords.has(m[1])) {
      return Boolean(stream.match(new RegExp(`^[ \\t]+${escapeRegExp(m[1])}[ \\t]*\\(`), false));
    }
    return !kw || kw.contextual;
  };

  /**
   * الكلمة السياقية كلمة مفتاحية في صيغتها فقط، وفي غيرها اسم عادي (خاص س = 1):
   *   خاص: في أول الجملة قبل كلمة تعريف أو تصريح.   عام: في أول الجملة قبل قائمة أسماء.
   * («باسم» تُعالج في سطر الاستيراد، حيث موضعها الوحيد.)
   */
  function contextualHere(text: string, atStart: boolean, stream: StringStream): boolean {
    // بلا_فحص تعبير: في أول الجملة أو داخل تعبير (اطبع(بلا_فحص طبيعي8(300)))
    if (tables.uncheckedWords.has(text) && !atStart) return Boolean(stream.match(startsIdent, false));
    if (!atStart) return false;
    if (tables.modifierWords.has(text)) {
      const m = stream.match(nextWord, false) as RegExpMatchArray | null;
      return Boolean(m && (tables.definitionWords.has(m[1]) || tables.constWords.has(m[1])));
    }
    if (tables.globalWords.has(text)) return Boolean(stream.match(contextualFollow, false));
    // منذ 0.7.0:  تعداد اسم:   هيكل_سي [معبّأ] اسم:   اخطاء:   بلا_فحص تعبير   بلا_افتراضي (وحدها)
    if (tables.enumWords.has(text)) return Boolean(stream.match(nameThenColon, false));
    if (tables.cStructWords.has(text)) return Boolean(stream.match(cStructFollow, false));
    if (tables.errorSetWords.has(text)) return Boolean(stream.match(/^[ \t]*:/, false));
    if (tables.uncheckedWords.has(text)) return Boolean(stream.match(startsIdent, false));
    if (tables.noDefaultWords.has(text)) return Boolean(stream.match(restIsBlank, false));
    return false;
  }

  function word(stream: StringStream, state: ModeState): TokenKind {
    const text = stream.current();
    const { atStart, afterDot } = state;
    const top = state.brackets[state.brackets.length - 1];
    const prev = state.prev;
    const afterModuleDot = state.afterModuleDot;
    state.atStart = false;
    state.afterDot = false;
    state.afterModuleDot = false;
    state.modulePending = false;
    state.prev = "";

    // سطر الاستيراد:  استورد مكتبه [باسم م]
    if (state.importStage === 1 || state.importStage === 3) {
      if (state.importStage === 3) state.modules.pop();          // الاسم البديل يحل محل اسم الملف
      state.modules.push(text);
      state.importStage = state.importStage === 1 ? 2 : 0;
      return "langModule";
    }
    if (state.importStage === 2) {
      state.importStage = tables.aliasWords.has(text) ? 3 : 0;
      if (state.importStage === 3) return "langKeyword";
    }
    // عضو وحدة:  شكل1.نقطة (نوع في موضع النوع)، مكتبه.مربع(3)، مكتبه.حد
    if (afterDot && afterModuleDot) {
      if (state.expectType || top === "type" || top === "functype") {
        state.expectType = false;
        return "langType";
      }
      return followedByCall(stream) ? "langCall" : "langVariable";
    }
    if (afterDot) return "langField";                 // ع.التالي.قيمة
    // اسم وحدة مستوردة قبل النقطة؛ توقّع النوع (إن وُجد) يبقى لما بعد النقطة
    // (في موضع النوع «اسم.اسم» نوع مؤهَّل بوحدته ولو لم تُستورد الوحدة: المجمّع يقرؤه كذلك ثم يخطّئه)
    const inType = state.expectType || top === "type" || top === "functype";
    if ((inType || state.modules.includes(text)) && !state.expectDefinition && stream.match(/^\.(?!\.)/, false)) {
      state.modulePending = true;
      return "langModule";
    }
    // «معبّأ» بين هيكل_سي واسمه:  هيكل_سي معبّأ رأس:
    if (state.expectDefinition && state.definesStruct && tables.packedWords.has(text) && stream.match(nameThenColon, false)) {
      return "langKeyword";
    }
    if (state.expectDefinition) {
      state.expectDefinition = false;
      // «هيكل اسم:» يفتح جسماً من الحقول؛ «داله اسم(» تليها المعاملات (ومثلها تصريح «خارجي»)
      if (state.definesStruct) state.structIndent = stream.indentation();
      else if (followedByCall(stream)) state.paramsNext = true;
      return "langDefinition";
    }
    if (state.expectType || top === "type" || top === "functype") {
      state.expectType = false;
      state.typeArgsNext = Boolean(followedByTypeArgs(stream));
      // نوع دالة:  داله(أنواع المعاملات) نوع_الإرجاع
      state.funcTypeNext = tables.functionWords.has(text) && Boolean(followedByCall(stream));
      return "langType";
    }
    if (state.expectParam && top === "params") {
      state.expectParam = false;
      state.expectType = followedByType(stream);
      return "langVariable";
    }

    // معامل منطقي (و، او) لا يبدأ جملة: في أولها هو اسم عادي عند المجمّع (و قاموس[نص] = {})
    const known = tables.keywords.get(text);
    const kw = atStart && known?.kind === "logic" ? undefined : known;
    // حقل في جسم هيكل: «اسم نوع [= قيمة]» (أو الصيغة القديمة بلا نوع)
    if (atStart && state.inStructBody && !(kw && !kw.contextual)) {
      state.expectType = followedByType(stream);
      return "langField";
    }
    if (tables.constants.has(text)) return "langConstant";
    // «باسم» يليها نص: اسم الدالة في مكتبة C بعد تصريحها (… كسر باسم "sqrt")؛ اسم يليه نص لا معنى آخر له
    if (tables.aliasWords.has(text) && stream.match(/^[ \t]*"/, false)) return "langKeyword";
    if (kw && (!kw.contextual || contextualHere(text, atStart, stream))) {
      if (tables.definitionWords.has(text)) {
        state.expectDefinition = true;
        state.definesStruct = tables.structWords.has(text);
      }
      if (atStart && kw.kind === "declaration") state.atStart = true;       // ثابت اسم نوع = ...
      if (atStart && tables.importWords.has(text)) state.importStage = 1;
      return kw.kind === "logic" ? "langLogicOperator" : "langKeyword";
    }
    // الإنشاء بالأسماء: لاعب(اسم = "علي", صحه = 80) — ما قبل '=' اسم حقل لا متغير
    if (top === "call" && (prev === "(" || prev === ",") && followedByAssign(stream)) return "langField";
    // تصريح متغير بنوعه: «م مؤشر[عدد] = ...»
    if (atStart && followedByType(stream)) {
      state.expectType = true;
      return "langVariable";
    }
    const builtin = tables.builtins.get(text);
    if (builtin && (builtin.reserved || followedByCall(stream))) return "langBuiltin";
    return followedByCall(stream) ? "langCall" : "langVariable";
  }

  function punctuation(p: string, stream: StringStream, state: ModeState) {
    const top = state.brackets[state.brackets.length - 1];
    if (p === "(") {
      state.brackets.push(state.funcTypeNext ? "functype" : state.paramsNext ? "params" : "call");
      state.expectParam = state.paramsNext && !state.funcTypeNext;
      if (!state.funcTypeNext) state.paramsNext = false;
      state.funcTypeNext = false;
    } else if (p === "[") {
      state.brackets.push(state.typeArgsNext ? "type" : "other");
    } else if (p === "{") {
      state.brackets.push("other");
    } else if (p === ")" || p === "]" || p === "}") {
      state.brackets.pop();
      // بعد قوس المعاملات (أو معاملات نوع دالة) يأتي نوع الإرجاع:  داله ف(...) قائمة[عدد]:   داله ف() !عدد:
      if ((top === "params" || top === "functype") && stream.match(new RegExp(`^[ \\t]*!?${tables.identChars}`), false)) {
        state.expectType = true;
      }
    } else if (p === "," && top === "params") {
      state.expectParam = true;
    } else if (p === ":" && state.brackets.length === 0) {
      state.atStart = true;            // جملة في السطر نفسه:  اذا شرط: جملة
      state.prev = p;
      state.afterDot = false;
      state.afterModuleDot = false;
      state.modulePending = false;
      state.typeArgsNext = false;
      return;
    }
    state.typeArgsNext = false;
    state.funcTypeNext = false;
    state.atStart = false;
    state.afterDot = p === ".";
    state.afterModuleDot = p === "." && state.modulePending;
    state.modulePending = false;
    state.importStage = 0;
    state.prev = p;
  }

  const fresh = (): ModeState => ({
    inString: false, expectDefinition: false, definesStruct: false, expectType: false, typeArgsNext: false, funcTypeNext: false, paramsNext: false,
    expectParam: false, atStart: true, afterDot: false, prev: "", brackets: [], structIndent: -1, inStructBody: false,
    importStage: 0, modules: [], modulePending: false, afterModuleDot: false,
  });

  /** اللغة سطرية: لا نص ولا قوس ولا نوع يمتد إلى السطر التالي؛ يبقى فقط «نحن في جسم هيكل». */
  function startLine(stream: StringStream, state: ModeState) {
    let { structIndent } = state;
    if (structIndent >= 0 && !stream.match(blankOrComment, false) && stream.indentation() <= structIndent) {
      structIndent = -1;
    }
    Object.assign(state, fresh(), { structIndent, inStructBody: structIndent >= 0, modules: state.modules });
  }

  /** رمز غير الأسماء وعلامات الترقيم: ينهي بداية الجملة وكل توقّع معلّق. */
  function other(state: ModeState) {
    state.atStart = false;
    state.afterDot = false;
    state.expectType = false;
    state.typeArgsNext = false;
    state.funcTypeNext = false;
    state.afterModuleDot = false;
    state.modulePending = false;
    state.importStage = 0;
    state.prev = "";
  }

  return StreamLanguage.define<ModeState>({
    name: "arabic-lang",
    startState: fresh,
    token(stream, state): TokenKind | null {
      if (stream.sol()) startLine(stream, state);
      if (state.inString) {
        if (stream.match(escape)) return "langEscape";
        if (stream.match(/^\\[^"]?/)) return "langString";       // «\» وحرف ليسا صيغة: نص كما كُتب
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
      if (state.importStage === 1) {
        // استورد "ادوات/نصوص": اسم الوحدة آخر جزء من المسار بلا امتداد
        const path = stream.match(/^"((?:[^"\\]|\\.)*)"/) as RegExpMatchArray | null;
        if (path) {
          other(state);
          const name = path[1].split("/").pop()!;
          const ext = tables.info.file_extension ?? "";
          state.modules.push(ext && name.endsWith(ext) ? name.slice(0, -ext.length) : name);
          state.importStage = 2;
          return "langString";
        }
      }
      if (stream.eat('"')) {
        other(state);
        state.inString = true;
        return "langString";
      }
      if (stream.peek() === "'") {
        other(state);
        if (stream.match(character)) return "langCharacter";
        stream.next();
        return "langInvalid";
      }
      if (stream.match(number)) {
        other(state);
        return "langNumber";
      }

      for (const pattern of compoundPatterns) {
        if (stream.match(pattern)) {
          other(state);
          state.expectDefinition = false;
          return "langKeyword";
        }
      }
      // «!» قبل نوع في موضع النوع جزء منه:  داله ف() !عدد:   م !عدد = ...
      if (state.expectType && stream.match(new RegExp(`^!(?=${tables.identChars})`))) return "langType";
      for (const op of tables.symbolOperators) {
        if (stream.match(op)) {
          other(state);
          return "langOperator";
        }
      }
      for (const p of tables.info.punctuation) {
        if (stream.match(p)) {
          punctuation(p, stream, state);
          return "langPunctuation";
        }
      }
      if (stream.match(ident)) return word(stream, state);

      const ch = stream.next();
      other(state);
      return ch && !identChar.test(ch) ? "langInvalid" : null;    // رمز لا تعرفه اللغة (مثل ؛ أو @)
    },
    blankLine(state) {
      state.inString = false;
    },
    copyState: (s) => ({ ...s, brackets: s.brackets.slice(), modules: s.modules.slice() }),
    tokenTable: tags,
    languageData: { commentTokens: { line: comment } },
  });
}

export function highlighting(): Extension {
  // أولوية قصوى كي لا يستبدل الثيم ألواننا
  return Prec.highest(syntaxHighlighting(highlightStyle));
}
