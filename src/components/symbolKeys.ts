// الرموز في المحرر: F12 أو Ctrl+نقر للانتقال إلى التعريف (في الملف، أو في وحدة مستوردة يفتحها المحرر)، وF2 لإعادة
// تسمية الرمز في الملف كله (لوحة صغيرة أسفل المحرر). المنطق كله في language/definition.ts.
import { Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView, Panel, keymap, showPanel } from "@codemirror/view";
import type { ModuleInfo, ModuleServices } from "../language/assist";
import { renameAt, renameTargetAt, resolveAt } from "../language/definition";
import { LanguageTables } from "../language/info";

/** يحدّد الاسم ويمرّر إليه. */
export function selectRange(view: EditorView, from: number, to: number) {
  view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, { y: "center" }), userEvent: "select.definition" });
  view.focus();
}

/** سطر العضو في وصف الوحدة (دوال وهياكل وثوابت)، أو null إن لم يُذكر فيه (تعداد مثلاً). */
function memberLine(info: ModuleInfo, member: string): number | null {
  const all = [...info.functions, ...info.structs, ...info.constants];
  return all.find((m) => m.name === member)?.line ?? null;
}

/**
 * ينتقل إلى تعريف الاسم عند pos. في الملف: يحدّده فوراً. في وحدة مستوردة: يسأل المجمّع عن ملفها ثم يطلب فتحه
 * (services.openDefinition). يرجع false إن لم يكن للاسم تعريف يُنتقل إليه.
 */
export function goToDefinition(view: EditorView, pos: number, tables: LanguageTables, services?: ModuleServices): boolean {
  const r = resolveAt(view.state.doc.toString(), pos, tables);
  if (!r) return false;
  const res = r.resolution;
  if (res.kind === "here") {
    selectRange(view, res.def.from, res.def.to);
    return true;
  }
  const open = services?.openDefinition;
  if (!services || !open) return false;
  const asks = res.kind === "module"
    ? [{ spec: res.spec, member: res.member }]
    : res.imports.map((imp) => ({ spec: imp.spec, member: res.name as string | null }));
  void (async () => {
    for (const { spec, member } of asks) {
      const info = await services.moduleInfo(spec).catch(() => null);
      if (!info) continue;
      const line = member === null ? null : memberLine(info, member);
      // اسم غير مؤهَّل: يُفتح الملف الذي يذكره المجمّع من أعضائه وحده
      if (res.kind === "imported" && line === null) continue;
      open({ file: info.file, standard: info.standard, member, line });
      return;
    }
  })();
  return true;
}

interface RenameState {
  pos: number;
  /** الاسم الحالي، أو null حين لا يُعاد تسمية شيء (message سبب ذلك). */
  word: string | null;
  message: string | null;
}

const setRename = StateEffect.define<RenameState | null>({
  map: (value, changes) => value && { ...value, pos: changes.mapPos(value.pos) },
});

export function symbolKeys(tables: LanguageTables, services?: ModuleServices): Extension {
  const renameField: StateField<RenameState | null> = StateField.define<RenameState | null>({
    create: () => null,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(setRename)) return e.value;
      return value && tr.docChanged ? { ...value, pos: tr.changes.mapPos(value.pos) } : value;
    },
    provide: (field) => showPanel.from(field, (state) => (state ? (view) => renamePanel(view, state) : null)),
  });

  const close = (view: EditorView) => {
    if (!view.state.field(renameField)) return false;
    view.dispatch({ effects: setRename.of(null) });
    view.focus();
    return true;
  };

  const startRename = (view: EditorView) => {
    const head = view.state.selection.main.head;
    if (view.state.readOnly) {
      view.dispatch({ effects: setRename.of({ pos: head, word: null, message: "هذا الملف للقراءة فقط: لا تُعاد فيه تسمية." }) });
      return true;
    }
    const target = renameTargetAt(view.state.doc.toString(), head, tables);
    view.dispatch({
      effects: setRename.of(target.ok ? { pos: head, word: target.word, message: null } : { pos: head, word: null, message: target.reason }),
    });
    return true;
  };

  function renamePanel(view: EditorView, state: RenameState): Panel {
    const dom = document.createElement("div");
    dom.className = "cm-rename-panel";
    dom.dir = "rtl";
    dom.dataset.testid = "rename-panel";
    const message = document.createElement("span");
    message.className = "cm-rename-message";
    message.dataset.testid = "rename-message";
    message.textContent = state.message ?? "";
    const button = (name: string, label: string, run: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.name = name;
      b.className = "cm-button";
      b.textContent = label;
      b.onclick = run;
      return b;
    };
    if (state.word === null) {
      dom.append(message, button("close", "إغلاق", () => close(view)));
      dom.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); close(view); } };
      return { dom, top: false, mount: () => (dom.querySelector("button") as HTMLButtonElement).focus() };
    }
    const label = document.createElement("label");
    label.textContent = `إعادة تسمية «${state.word}» في هذا الملف إلى:`;
    const input = document.createElement("input");
    input.name = "rename";
    input.className = "cm-textfield";
    input.value = state.word;
    input.setAttribute("aria-label", "الاسم الجديد");
    label.append(" ", input);
    const apply = () => {
      const current = view.state.field(renameField);
      if (!current) return;
      if (view.state.readOnly) return;
      const result = renameAt(view.state.doc.toString(), current.pos, input.value, tables);
      if (!result.ok) {
        message.textContent = result.reason;
        input.focus();
        return;
      }
      view.dispatch({ changes: result.changes, effects: setRename.of(null), userEvent: "input.rename", scrollIntoView: true });
      view.focus();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); apply(); }
      else if (e.key === "Escape") { e.preventDefault(); close(view); }
    };
    dom.append(label, button("apply", "إعادة التسمية", apply), button("cancel", "إلغاء", () => close(view)), message);
    return { dom, top: false, mount: () => { input.focus(); input.select(); } };
  }

  return [
    renameField,
    keymap.of([
      { key: "F12", run: (view) => goToDefinition(view, view.state.selection.main.head, tables, services), preventDefault: true },
      { key: "F2", run: startRename, preventDefault: true },
      { key: "Escape", run: close },
    ]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null || !goToDefinition(view, pos, tables, services)) return false;
        event.preventDefault();
        return true;
      },
    }),
    EditorView.theme({
      ".cm-rename-panel": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", padding: "6px 10px" },
      ".cm-rename-panel input": { minWidth: "12em" },
      ".cm-rename-message": { color: "#f48771" },
    }),
  ];
}
