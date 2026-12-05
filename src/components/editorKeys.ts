// البحث والاستبدال في الملف: لوحة بحث CodeMirror (Ctrl+F) بعباراتها الإنجليزية، وCtrl+H يفتحها والمؤشر في حقل الاستبدال.
import { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";


/** يفتح لوحة البحث (أو يُبقيها) ويضع المؤشر في حقل الاستبدال. */
export function openReplacePanel(view: EditorView): boolean {
  openSearchPanel(view);
  const field = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]");
  if (!field) return false;
  field.focus();
  field.select();
  return true;
}

export function searchSetup(): Extension {
  return [
    keymap.of([{ key: "Mod-h", run: openReplacePanel, scope: "editor search-panel", preventDefault: true }]),
  ];
}
