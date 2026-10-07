import { forwardRef, useImperativeHandle, useRef } from "react";
import CodeMirror, { ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { historyField } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { vscodeDark } from "@uiw/codemirror-theme-vscode";
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Tag, tags as t } from "@lezer/highlight";
import { Prec } from "@codemirror/state";

// 1. إنشاء وسوم مخصصة لضمان عدم استبدال الألوان من قبل الثيم
const arabicKeywordTag = Tag.define();
const arabicFunctionTag = Tag.define();

// قائمة الكلمات المفتاحية والدوال (تمت إضافة جميع الكلمات المطلوبة)
const keywords = [
  "اذا", "غير ذلك",
  "داله", "ارجع",
  "طالما",
  "لكل", "في",
  "صواب", "خطاء", "خطأ",
  "نص", "رمز", "عدد", "كسر", "منطقي",
  "هيكل"
];

const builtInFunctions = ["اطبع", "اضف"];

// 2. قواعد التحليل اللغوي للغة م
export const myArabicLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.eatSpace()) return null;

    // التعليقات (#)
    if (stream.match("#")) {
      stream.skipToEnd();
      return "comment";
    }

    // النصوص ("...")
    if (stream.match(/"(?:[^"\\]|\\.)*"/)) {
      return "string";
    }

    // الأرقام
    if (stream.match(/\d+/)) {
      return "number";
    }

    // الكلمات والحروف العربية والإنجليزية
    if (stream.match(/^[\u0600-\u06FFa-zA-Z_][\u0600-\u06FFa-zA-Z0-9_]*/)) {
      const word = stream.current();

      // الكلمات المفتاحية (تأخذ الوسم المخصص للكلمات)
      if (keywords.includes(word)) {
        return "arabicKeyword";
      }

      // الدوال المدمجة أو أي دالة متبوعة بـ "(" (تأخذ الوسم المخصص للدوال)
      if (builtInFunctions.includes(word) || stream.peek() === "(") {
        return "arabicFunction";
      }

      return "variableName";
    }

    stream.next();
    return null;
  },

  // ربط أسماء التوكينات بالوسوم المخصصة
  tokenTable: {
    arabicKeyword: arabicKeywordTag,
    arabicFunction: arabicFunctionTag,
  },
});

// 3. تحديد الألوان المخصصة
export const arabicHighlightStyle = HighlightStyle.define([
  // الكلمات المفتاحية باللون الأحمر
  { tag: arabicKeywordTag, color: "#ff4d4d", fontWeight: "bold" },

  // الدوال المدمجة والاستدعاءات باللون الأصفر
  { tag: arabicFunctionTag, color: "#ffeb3b", fontWeight: "bold" },

  // بقية العناصر
  { tag: t.comment, color: "#6a9955", fontStyle: "italic" },
  { tag: t.string, color: "#ce9178" },
  { tag: t.number, color: "#b5cea8" },
  { tag: t.variableName, color: "#9cdcfe" },
]);

// سجل التراجع يُحفظ مع حالة كل ملف ويُستعاد عند العودة إليه
const stateFields = { history: historyField };

export interface CodeEditorHandle {
  /** لقطة من حالة المحرر (النص + سجل التراجع + موضع المؤشر) تُحفظ قبل تبديل الملف. */
  snapshot: () => unknown | null;
  view: () => EditorView | null;
}

interface CodeEditorProps {
  /** مفتاح الملف المعروض: تغيّره يُنشئ محرراً جديداً، فلا يختلط سجل تراجع ملف بآخر. */
  docKey: string;
  value: string;
  /** لقطة سابقة لهذا الملف إن وُجدت. */
  savedState: unknown | null;
  onChange: (value: string) => void;
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  ({ docKey, value, savedState, onChange }, ref) => {
    const cm = useRef<ReactCodeMirrorRef>(null);

    useImperativeHandle(ref, () => ({
      snapshot: () => (cm.current?.view ? cm.current.view.state.toJSON(stateFields) : null),
      view: () => cm.current?.view ?? null,
    }));

    return (
      <CodeMirror
        key={docKey}
        ref={cm}
        value={value}
        height="100%"
        theme={vscodeDark}
        initialState={savedState ? { json: savedState, fields: stateFields } : undefined}
        extensions={[
          myArabicLanguage,
          // إعطاء أولوية قصوى لنمط التظليل الخاص بنا
          Prec.highest(syntaxHighlighting(arabicHighlightStyle)),
        ]}
        onChange={onChange}
        style={{
          fontSize: "16px",
          height: "100%",
          textAlign: "right",
        }}
      />
    );
  },
);
