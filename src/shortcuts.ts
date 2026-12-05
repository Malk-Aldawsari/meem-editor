// اختصارات لوحة المفاتيح كما تعرضها نافذة «اختصارات لوحة المفاتيح» (F1). قائمة واحدة: ما يُعرض هنا يعمل في
// المحرر، ومعظمه يختبره السيناريو الكامل (src/e2e/scenario.ts، «اختصارات»).

export interface Shortcut {
  /** بدائل تؤدي الأمر نفسه (تُعرض «أ أو ب»). */
  keys: string[];
  what: string;
}

export const SHORTCUTS: Array<{ group: string; items: Shortcut[] }> = [
  {
    group: "Files",
    items: [
      { keys: ["Ctrl+S"], what: "Save the file" },
      { keys: ["Ctrl+W"], what: "Close the tab (asks if it has unsaved changes)" },
    ],
  },
  {
    group: "Editing",
    items: [
      { keys: ["Ctrl+Z"], what: "Undo" },
      { keys: ["Ctrl+Y", "Ctrl+Shift+Z"], what: "Redo" },
      { keys: ["Ctrl+/"], what: "Comment or uncomment the line (//)" },
      { keys: ["Ctrl+Space"], what: "Completion suggestions" },
      { keys: ["Ctrl+]"], what: "Indent" },
      { keys: ["Ctrl+["], what: "Outdent" },
      { keys: ["Alt+↑"], what: "Move the line up" },
      { keys: ["Alt+↓"], what: "Move the line down" },
      { keys: ["Ctrl+Shift+K"], what: "Delete the line" },
      { keys: ["Ctrl+D"], what: "Select the next occurrence of the word" },
      { keys: ["F12", "Ctrl+Click"], what: "Go to the definition of a name: in the file, in an imported module (module.func), or a field or enum member after a dot" },
      { keys: ["F2"], what: "Rename a symbol in the whole file, including a struct field and its named arguments (strings and comments are untouched)" },
    ],
  },
  {
    group: "Search in the file",
    items: [
      { keys: ["Ctrl+F"], what: "Find" },
      { keys: ["Ctrl+H"], what: "Find and replace" },
      { keys: ["Enter", "F3"], what: "Next match" },
      { keys: ["Shift+Enter", "Shift+F3"], what: "Previous match" },
      { keys: ["Ctrl+Alt+G"], what: "Go to line" },
      { keys: ["Escape"], what: "Close the search panel" },
    ],
  },
  {
    group: "Terminal",
    items: [
      { keys: ["Ctrl+`"], what: "Show or hide the terminal" },
      { keys: ["Ctrl+Shift+C"], what: "Copy the terminal selection" },
      { keys: ["Ctrl+Shift+V"], what: "Paste into the terminal" },
      { keys: ["Ctrl+Shift+F"], what: "Search the terminal history" },
      { keys: ["Ctrl+="], what: "Larger font" },
      { keys: ["Ctrl+-"], what: "Smaller font" },
      { keys: ["Ctrl+0"], what: "Default font size" },
      { keys: ["Ctrl+C"], what: "Stop the program running in the terminal" },
    ],
  },
  {
    group: "General",
    items: [
      { keys: ["F1"], what: "This window" },
      { keys: ["Escape"], what: "Close the open dialog" },
    ],
  },
];
