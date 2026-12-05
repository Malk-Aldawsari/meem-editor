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
 * ومنذ ميم 0.14–0.16 (حسب features في وصف المجمّع):
 *   tuple       نوع صف في موضع النوع:  (خارج عدد64, باقي عدد64) — اسم ثم نوع، وقوسه جزء من النوع
 *   typeparams  معاملات نوع بعد اسم يُعرَّف:  داله اكبر[ن](...)، هيكل زوج[ا, ب]: — أسماء تُعرَّف لا أنواع
 *   errset      مجموعة أخطاء في نوع الإرجاع:  داله ف() !{غير_موجود, ممنوع} نص:
 */
type BracketKind = "call" | "params" | "type" | "functype" | "other" | "tuple" | "typeparams" | "errset";

interface ModeState {
  inString: boolean;
  /** عمق تعليق الكتلة المفتوح (متداخل، منذ 0.18.1): يمتد عبر الأسطر. */
  blockDepth: number;
  /** رقم السطر الحالي (من 1): «#!» في السطر الأول وحده سطر تنفيذ. */
  line: number;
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
  /** القوس المربع التالي يفتح معاملات نوع لاسم يُعرَّف (داله ف[ن]، هيكل زوج[ا, ب]). */
  typeParamsNext: boolean;
  /** القوس المعقوف التالي يفتح مجموعة أخطاء (بعد «!» في موضع النوع). */
  errSetNext: boolean;
  /** الاسم الذي يُعرَّف الآن تعداد (تعداد اسم:)؛ وبعد نقطتيه قد يأتي عرضه:  تعداد حالة: طبيعي16 */
  definesEnum: boolean;
  enumHeader: boolean;
  /** إزاحة سطر «تعداد الاسم:» الذي نحن داخل جسمه (أعضاؤه، وقد تحمل حمولة:  دائرة(نق كسر64))؛ -1 خارجه. */
  enumIndent: number;
  inEnumBody: boolean;
  /** الأنواع المعمَّمة المعرَّفة حتى هذا السطر (هيكل زوج[ا, ب]:): بعدها «زوج[نص, كسر64](...)» وسائط نوع صريحة. */
  generics: string[];
  /** الاستدعاء الذي يليه قوسه (اسمه)، واستدعاءات القوس المفتوحة بأسمائها ورقم الوسيط الحالي. */
  callNext: string;
  calls: { name: string; arg: number }[];
}

const DIGIT = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function buildMode(tables: LanguageTables) {
  const ident = new RegExp(`^${tables.identChars}+`);
  const identChar = new RegExp(tables.identChars);
  const has = (feature: string) => tables.info.features.includes(feature);
  const tuples = has("tuples");
  const taggedUnion = has("tagged-union");
  const genericDefs = has("generic-functions") || has("generic-types");
  const explicitTypeArgs = has("explicit-type-arguments");
  const opaqueCStruct = has("opaque-c-struct");
  const traits = has("traits");
  const typeArgsInCalls = has("number-bases") && tuples;          // 0.14
  const typeArgPositions = new Map<string, number[]>();
  // منذ 0.18 يعلنها المجمّع في type_args لكل مدمجة
  for (const [name, b] of tables.builtins) {
    if (b.type_args?.length) typeArgPositions.set(name, b.type_args);
  }
  // منذ 0.14 (number-bases): 0xFF و0b1010، والأُسّ 1.5e10 (أضافه 0.12؛ يُتبع هنا الميزة التي يعلنها المجمّع)
  const number = has("number-bases")
    ? new RegExp(`^(?:0[xX][0-9A-Fa-f]+|0[bB][01]+|${DIGIT}+(?:\\.(?!\\.)${DIGIT}*)?(?:[eE][+-]?${DIGIT}+)?)`)
    : new RegExp(`^${DIGIT}+(?:\\.(?!\\.)${DIGIT}*)?`);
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
  const block = tables.info.block_comment;
  const shebang = block?.shebang;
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
  // الهيكل المبهم (0.14):  هيكل_سي ملف_c   بلا نقطتين ولا حقول
  const opaqueFollow = new RegExp(`^[ \\t]+${tables.identChars}+[ \\t]*(?:${escapeRegExp(tables.info.comment)}|$)`);
  // نوع صف بعد اسم:  ز (س عدد64, ص عدد64)   ومعامل  داله مجموع(ز (س عدد64, ...))
  // (بفراغ قبل القوس: «اطبع(س و ص)» استدعاء لا صف)
  const tupleAhead = new RegExp(`^[ \\t]+!?\\([ \\t]*(${tables.identChars}+)[ \\t]+!?(${tables.identChars}+)`);
  // وسائط نوع صريحة لنوع معمَّم: المجمّع يقرأ «اسم[...]» وسائط نوع حين فيها فاصلة (نتيجة[عدد64] وحدها فهرسة عند المحلل)
  const typeArgsWithComma = /^[ \t]*\[[^\]]*,/;
  const restIsBlank = new RegExp(`^[ \\t]*(?:${escapeRegExp(comment)}|$)`);
  const startsNumber = new RegExp(`^${DIGIT}`);

  const followedByCall = (stream: StringStream) => stream.match(/^[ \t]*\(/, false);
  const followedByTypeArgs = (stream: StringStream) => stream.match(/^[ \t]*\[/, false);
  const followedByAssign = (stream: StringStream) => stream.match(/^[ \t]*=(?!=)/, false);
  /** هل يلي الاسمَ اسمٌ آخر (لا عدد ولا كلمة مفتاحية)؟ هذا شكل التصريح: «اسم نوع». */
  const followedByType = (stream: StringStream): boolean => {
    if (tuples) {
      const t = stream.match(tupleAhead, false) as RegExpMatchArray | null;
      if (t && !startsNumber.test(t[2]) && !tables.keywords.has(t[1])) {
        const kw = tables.keywords.get(t[2]);
        if (!kw || kw.contextual || tables.types.has(t[2])) return true;
      }
    }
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
    if (tables.cStructWords.has(text)) {
      return Boolean(stream.match(cStructFollow, false) || (opaqueCStruct && stream.match(opaqueFollow, false)));
    }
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
    state.callNext = followedByCall(stream) ? text : "";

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
        // نوع معمَّم من وحدة (0.17):  مجموعات.كومة[عدد64]  — وسائطه أنواع كما بعد الاسم غير المؤهَّل
        state.typeArgsNext = Boolean(followedByTypeArgs(stream));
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
      // معاملات نوع بعد الاسم:  داله اكبر[ن](...)   هيكل زوج[ا, ب]:   تعداد نتيجة[ن]:
      if (genericDefs && followedByTypeArgs(stream)) {
        state.typeParamsNext = true;
        if (state.definesStruct || state.definesEnum) state.generics.push(text);
      }
      // «هيكل اسم:» يفتح جسماً من الحقول؛ «تعداد اسم:» جسماً من الأعضاء؛ «داله اسم(» تليها المعاملات (ومثلها «خارجي»)
      if (state.definesStruct) state.structIndent = stream.indentation();
      else if (state.definesEnum) {
        state.enumIndent = stream.indentation();
        state.enumHeader = true;
      } else if (followedByCall(stream)) state.paramsNext = true;
      return "langDefinition";
    }
    // معاملات النوع نفسها أسماء تُعرَّف (ن، م)، لا أنواع
    if (top === "typeparams") return "langDefinition";
    if (state.expectType || top === "type" || top === "functype") {
      state.expectType = false;
      state.typeArgsNext = Boolean(followedByTypeArgs(stream));
      // نوع دالة:  داله(أنواع المعاملات) نوع_الإرجاع
      state.funcTypeNext = tables.functionWords.has(text) && Boolean(followedByCall(stream));
      return "langType";
    }
    if (state.expectParam && (top === "params" || top === "tuple")) {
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
        state.definesEnum = tables.enumWords.has(text);
      }
      if (atStart && kw.kind === "declaration") state.atStart = true;       // ثابت اسم نوع = ...
      if (atStart && tables.importWords.has(text)) state.importStage = 1;
      return kw.kind === "logic" ? "langLogicOperator" : "langKeyword";
    }
    // الإنشاء بالأسماء: لاعب(اسم = "علي", صحه = 80) — ما قبل '=' اسم حقل لا متغير
    if (top === "call" && (prev === "(" || prev === ",") && followedByAssign(stream)) return "langField";
    // عضو تعداد بحمولة (الاتحاد الموسوم، 0.15):  دائرة(نق كسر64) — ما بين القوسين كالمعاملات: اسم ثم نوع
    if (taggedUnion && atStart && state.inEnumBody && followedByCall(stream)) {
      state.paramsNext = true;
      return "langVariable";
    }
    // تصريح متغير بنوعه: «م مؤشر[عدد] = ...»
    if (atStart && followedByType(stream)) {
      state.expectType = true;
      return "langVariable";
    }
    // وسيط نوع لمدمجة تأخذ نوعاً (منذ 0.14):  حوّل(س, مؤشر[عدد32])   احجز(مصفوفة[بايت, 3], 2)
    // المحلل يقرأ نوعاً اسماً يليه «[» في موضع النوع وحده؛ والاسم المفرد تعبير كما كان (حلل(ن, عدد64))
    const call = state.calls[state.calls.length - 1];
    if (typeArgsInCalls && top === "call" && call && (prev === "(" || prev === ",") && followedByTypeArgs(stream)
        && typeArgPositions.get(call.name)?.includes(call.arg)) {
      state.typeArgsNext = true;
      return "langType";
    }
    // نوع معمَّم بوسائط نوع صريحة (0.16):  زوج[نص, كسر64]("طول", 2.5)   اما[نص, عدد64].يمين(9)
    if (explicitTypeArgs && state.generics.includes(text) && stream.match(typeArgsWithComma, false)) state.typeArgsNext = true;
    const builtin = tables.builtins.get(text);
    if (builtin && (builtin.reserved || followedByCall(stream))) return "langBuiltin";
    return followedByCall(stream) ? "langCall" : "langVariable";
  }

  function punctuation(p: string, stream: StringStream, state: ModeState) {
    const top = state.brackets[state.brackets.length - 1];
    if (p === "(") {
      const kind = state.funcTypeNext ? "functype" : state.paramsNext ? "params" : "call";
      state.brackets.push(kind);
      if (kind === "call") state.calls.push({ name: state.callNext, arg: 0 });
      state.callNext = "";
      state.expectParam = state.paramsNext && !state.funcTypeNext;
      if (!state.funcTypeNext) state.paramsNext = false;
      state.funcTypeNext = false;
    } else if (p === "[") {
      state.brackets.push(state.typeParamsNext ? "typeparams" : state.typeArgsNext ? "type" : "other");
      state.typeParamsNext = false;
    } else if (p === "{") {
      state.brackets.push(state.errSetNext ? "errset" : "other");
      state.errSetNext = false;
    } else if (p === ")" || p === "]" || p === "}") {
      if (state.brackets.pop() === "call") state.calls.pop();
      // بعد قوس المعاملات (أو معاملات نوع دالة، أو مجموعة الأخطاء) يأتي نوع الإرجاع:
      //   داله ف(...) قائمة[عدد]:   داله ف() !عدد:   داله ف() (ا عدد64, ب عدد64):   داله ف() !{خطأ} نص:
      if ((top === "params" || top === "functype" || top === "errset") && stream.match(returnTypeAhead, false)) {
        state.expectType = true;
      }
      // بعد معاملات النوع:  داله اكبر[ن](ا ن, ...) — القوس التالي معاملات الدالة
      if (top === "typeparams" && followedByCall(stream)) state.paramsNext = true;
    } else if (p === "," && (top === "params" || top === "tuple")) {
      state.expectParam = true;
    } else if (p === "," && top === "call" && state.calls.length) {
      state.calls[state.calls.length - 1].arg++;
    } else if (p === ":" && state.brackets.length === 0) {
      // عرض التعداد بعد نقطتي رأسه:  تعداد حالة: طبيعي16
      if (state.enumHeader && stream.match(new RegExp(`^[ \\t]*${tables.identChars}`), false)) {
        state.enumHeader = false;
        state.expectType = true;
        state.prev = p;
        return;
      }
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
    inString: false, blockDepth: 0, line: 0, expectDefinition: false, definesStruct: false, expectType: false, typeArgsNext: false, funcTypeNext: false, paramsNext: false,
    expectParam: false, atStart: true, afterDot: false, prev: "", brackets: [], structIndent: -1, inStructBody: false,
    importStage: 0, modules: [], modulePending: false, afterModuleDot: false,
    typeParamsNext: false, errSetNext: false, definesEnum: false, enumHeader: false, enumIndent: -1, inEnumBody: false, generics: [],
    callNext: "", calls: [],
  });
  const returnTypeAhead = new RegExp(`^[ \\t]*!?(?:${tables.identChars}${tuples ? "|\\(|\\{" : ""})`);

  /**
   * اللغة سطرية إلا داخل قوس (منذ 0.11: التعبير على عدة أسطر داخل () و[] و{}): القوس المفتوح وما ينتظره (اسم معامل بعد
   * فاصلة) يمتدان إلى السطر التالي؛ وما عداهما يبدأ من جديد، ويبقى «نحن في جسم هيكل أو تعداد».
   */
  function startLine(stream: StringStream, state: ModeState) {
    let { structIndent, enumIndent } = state;
    const blank = Boolean(stream.match(blankOrComment, false));
    if (structIndent >= 0 && !blank && stream.indentation() <= structIndent) structIndent = -1;
    if (enumIndent >= 0 && !blank && stream.indentation() <= enumIndent) enumIndent = -1;
    const open = state.brackets.length > 0 ? { brackets: state.brackets, calls: state.calls, expectParam: state.expectParam, atStart: false } : {};
    Object.assign(state, fresh(), {
      structIndent, inStructBody: structIndent >= 0, enumIndent, inEnumBody: enumIndent >= 0,
      modules: state.modules, generics: state.generics, blockDepth: state.blockDepth, line: state.line + 1,
    }, open);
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
    name: "meem",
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
      // تعليق كتلة مفتوح (متداخل): إلى إغلاقه أو آخر السطر
      if (state.blockDepth > 0) {
        while (!stream.eol()) {
          if (block && stream.match(block.close)) {
            if (--state.blockDepth === 0) break;
          } else if (block && block.nested && stream.match(block.open)) state.blockDepth++;
          else stream.next();
        }
        return "langComment";
      }
      // سطر التنفيذ «#!» في أول الملف
      if (shebang && state.line === 1 && stream.pos === 0 && stream.match(shebang)) {
        stream.skipToEnd();
        return "langComment";
      }
      if (stream.eatSpace()) return null;

      if (block && stream.match(block.open)) {
        state.blockDepth = 1;
        while (!stream.eol()) {
          if (stream.match(block.close)) {
            if (--state.blockDepth === 0) break;
          } else if (block.nested && stream.match(block.open)) state.blockDepth++;
          else stream.next();
        }
        return "langComment";
      }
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
      // «!» قبل نوع في موضع النوع جزء منه:  داله ف() !عدد:   م !عدد = ...   ومنذ 0.14: !(صف)  و!{مجموعة أخطاء} نوع
      if (state.expectType && stream.match(new RegExp(`^!(?=${tables.identChars})`))) return "langType";
      if (tuples && state.expectType && stream.match(/^!(?=[ \t]*[({])/)) {
        state.errSetNext = Boolean(stream.match(/^[ \t]*\{/, false));
        if (state.errSetNext) state.expectType = false;
        return "langType";
      }
      // قوس نوع الصف في موضع النوع:  داله ف() (ا عدد64, ب عدد64):   قائمة[(س كسر64, ...)] — اسم ثم نوع كالمعاملات
      const topNow = state.brackets[state.brackets.length - 1];
      if (tuples && !state.funcTypeNext && (state.expectType || topNow === "type") && stream.eat("(")) {
        state.brackets.push("tuple");
        state.expectType = false;
        state.expectParam = true;
        state.atStart = false;
        state.typeArgsNext = false;
        state.prev = "(";
        return "langPunctuation";
      }
      for (const op of tables.symbolOperators) {
        if (stream.match(op)) {
          // دالة اسمها معامل (السمات، 0.17):  داله <(ا درجة, ب درجة) منطقي:  — تليها المعاملات كأي دالة
          if (traits && state.expectDefinition && !state.definesStruct && !state.definesEnum && followedByCall(stream)) {
            state.expectDefinition = false;
            state.paramsNext = true;
            state.atStart = false;
            return "langOperator";
          }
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
      state.line++;
    },
    copyState: (s) => ({
      ...s, brackets: s.brackets.slice(), modules: s.modules.slice(), generics: s.generics.slice(),
      calls: s.calls.map((c) => ({ ...c })),
    }),
    tokenTable: tags,
    languageData: { commentTokens: block ? { line: comment, block: { open: block.open, close: block.close } } : { line: comment } },
  });
}

export function highlighting(): Extension {
  // أولوية قصوى كي لا يستبدل الثيم ألواننا
  return Prec.highest(syntaxHighlighting(highlightStyle));
}
