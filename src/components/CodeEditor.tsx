import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import CodeMirror, { ReactCodeMirrorRef } from "@uiw/react-codemirror";
import { vscodeDark } from "@uiw/codemirror-theme-vscode";
import { historyField } from "@codemirror/commands";
import { bidiIsolation } from "../language/bidi";
import { searchSetup } from "./editorKeys";
import { lintGutter, linter, setDiagnostics } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { LanguageTables } from "../language/info";
import { buildMode, highlighting } from "../language/mode";
import { indentation } from "../language/indent";
import { ModuleServices, assistance, completionSource } from "../language/assist";
import { CompilerDiagnostic, positionOf, toEditorDiagnostics } from "../language/diagnostics";
import { fixTransaction } from "../language/fix";
import { symbolKeys, selectRange } from "./symbolKeys";
import { topLevelDefinition } from "../language/definition";

// سجل التراجع يُحفظ مع حالة كل ملف ويُستعاد عند العودة إليه
const stateFields = { history: historyField };

export interface CodeEditorHandle {
  /** لقطة من حالة المحرر (النص + سجل التراجع + موضع المؤشر) تُحفظ قبل تبديل الملف. */
  snapshot: () => unknown | null;
  view: () => EditorView | null;
  /** ينقل المؤشر إلى (سطر، عمود) كما يعدّهما المجمّع، ويُظهر الموضع. */
  jumpTo: (line: number, column: number) => void;
  /** يستبدل النص بناتج الإصلاح في معاملة واحدة (تراجع واحد يلغيها)؛ false إن لم يتغير شيء. */
  applyFix: (fixed: string) => boolean;
  /** يحدّد تعريف الاسم في مستوى الملف المعروض (دالة، هيكل، تعداد، ثابت أو متغير)؛ false إن لم يوجد. */
  revealDefinition: (name: string) => boolean;
}

interface CodeEditorProps {
  /** مفتاح الملف المعروض: تغيّره يُنشئ محرراً جديداً، فلا يختلط سجل تراجع ملف بآخر. */
  docKey: string;
  value: string;
  /** لقطة سابقة لهذا الملف إن وُجدت. */
  savedState: unknown | null;
  /** جداول اللغة المبنية من وصف المجمّع: منها التلوين والإكمال والتلميحات والإزاحة. */
  tables: LanguageTables;
  /** ما يسأل عنه الإكمالُ المجمّعَ: وصف الوحدات المستوردة والوحدات المتاحة (دالتان ثابتتا الهوية). */
  services: ModuleServices;
  /** أخطاء وتحذيرات المجمّع للنص الحالي. */
  diagnostics: CompilerDiagnostic[];
  onChange: (value: string) => void;
  /** للقراءة فقط (ملف من المكتبة القياسية): لا تعديل، والتحديد والتنقل والبحث تعمل. */
  readOnly?: boolean;
}

export const CodeEditor = forwardRef<CodeEditorHandle, CodeEditorProps>(
  ({ docKey, value, savedState, tables, services, diagnostics, onChange, readOnly = false }, ref) => {
    const cm = useRef<ReactCodeMirrorRef>(null);
    // دالة ثابتة الهوية: تغيّر onChange مع كل رسم يجعل المكوّن يعيد تهيئة كل الإضافات
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const handleChange = useCallback((text: string) => onChangeRef.current(text), []);
    const [created, setCreated] = useState(0);

    useImperativeHandle(ref, () => ({
      snapshot: () => (cm.current?.view ? cm.current.view.state.toJSON(stateFields) : null),
      view: () => cm.current?.view ?? null,
      jumpTo: (line, column) => {
        const view = cm.current?.view;
        if (!view) return;
        const pos = positionOf(view.state.doc, line, column);
        view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
        view.focus();
      },
      revealDefinition: (name) => {
        const view = cm.current?.view;
        const def = view && topLevelDefinition(view.state.doc.toString(), name, tables);
        if (!view || !def) return false;
        selectRange(view, def.from, def.to);
        return true;
      },
      applyFix: (fixed) => {
        const view = cm.current?.view;
        const spec = view && !view.state.readOnly && fixTransaction(view.state, fixed);
        if (!view || !spec) return false;
        view.dispatch(spec);
        view.focus();
        return true;
      },
    }));

    const extensions = useMemo(() => {
      const mode = buildMode(tables);
      return [
        mode,
        mode.data.of({ autocomplete: completionSource(tables, services) }),
        highlighting(),
        indentation(tables),
        assistance(tables),
        bidiIsolation(tables),
        // linter(null): حالة العلامات جزء ثابت من الإعداد، فلا تُمحى حين يعيد المكوّن تهيئة إضافاته
        linter(null),
        lintGutter(),
        searchSetup(),
        symbolKeys(tables, services),
        EditorState.readOnly.of(readOnly),
      ];
    }, [tables, services, readOnly]);

    // علامات الأخطاء تُحسب على النص الحالي؛ تُعاد عند وصول نتيجة فحص جديدة أو إنشاء المحرر
    useEffect(() => {
      const view = cm.current?.view;
      if (!view) return;
      view.dispatch(setDiagnostics(view.state, toEditorDiagnostics(view.state.doc, diagnostics)));
    }, [diagnostics, created, docKey]);

    return (
      <CodeMirror
        key={docKey}
        ref={cm}
        value={value}
        height="100%"
        theme={vscodeDark}
        indentWithTab={false}
        initialState={savedState ? { json: savedState, fields: stateFields } : undefined}
        extensions={extensions}
        onCreateEditor={() => setCreated((n) => n + 1)}
        onChange={handleChange}
        style={{
          fontSize: "16px",
          height: "100%",
          textAlign: "right",
        }}
      />
    );
  },
);
