// الرموز في المحرر: F12 أو Ctrl+نقر للانتقال إلى التعريف (في الملف، أو في وحدة مستوردة يفتحها المحرر). المنطق كله
// في language/definition.ts.
import { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { ModuleInfo, ModuleServices } from "../language/assist";
import { resolveAt } from "../language/definition";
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

export function symbolKeys(tables: LanguageTables, services?: ModuleServices): Extension {
  return [
    keymap.of([
      { key: "F12", run: (view) => goToDefinition(view, view.state.selection.main.head, tables, services), preventDefault: true },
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
  ];
}
