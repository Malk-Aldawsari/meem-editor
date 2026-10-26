// البحث والاستبدال في الملف: لوحة بحث CodeMirror (Ctrl+F) بعبارات عربية، وCtrl+H يفتحها والمؤشر في حقل الاستبدال.
import { EditorState, Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";

/** عبارات CodeMirror الظاهرة للمستخدم (لوحة البحث، والذهاب إلى سطر، والتشخيصات، والإكمال). */
export const ARABIC_PHRASES: Record<string, string> = {
  "Find": "بحث",
  "Replace": "استبدال",
  "next": "التالي",
  "previous": "السابق",
  "all": "الكل",
  "match case": "مطابقة الحالة",
  "regexp": "تعبير نمطي",
  "by word": "كلمة كاملة",
  "replace": "استبدل",
  "replace all": "استبدل الكل",
  "close": "إغلاق",
  "current match": "المطابقة الحالية",
  "on line": "في السطر",
  "replaced $ matches": "استُبدلت $ مطابقات",
  "replaced match on line $": "استُبدلت المطابقة في السطر $",
  "Go to line": "الذهاب إلى السطر",
  "go": "اذهب",
  "Diagnostics": "التشخيصات",
  "No diagnostics": "لا تشخيصات",
  "Completions": "الإكمال",
  "Control character": "محرف تحكم",
};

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
    EditorState.phrases.of(ARABIC_PHRASES),
    keymap.of([{ key: "Mod-h", run: openReplacePanel, scope: "editor search-panel", preventDefault: true }]),
  ];
}
