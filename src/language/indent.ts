// الإزاحة: Tab = مستوى واحد (4 مسافات)، وإزاحة تلقائية بعد سطر ينتهي بـ ':'، وإزاحة عكسية عند "غير ذلك".
import { indentLess, indentMore } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { EditorSelection, EditorState, Extension, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { LanguageTables } from "./info";

const leading = (text: string) => /^[ \t]*/.exec(text)![0];

/** هل ينتهي الكود في هذا النص بـ ':' (مع تجاهل تعليق أو فراغ في آخره، وما بداخل النصوص)؟ */
export function endsWithColon(text: string, comment: string): boolean {
  let inString = false;
  let last = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (text.startsWith(comment, i)) break;
    if (ch !== " " && ch !== "\t") last = ch;
  }
  return last === ":";
}

export function indentation(tables: LanguageTables): Extension {
  const unit = " ".repeat(tables.indentUnit);
  const comment = tables.info.comment;
  // كلمات تُرجع السطر إلى مستوى الشرط: كلمة مفردة بدورها عند المجمّع (else و else_if منذ 0.18: else و elif)،
  // أو كلمة مركبة معلَّمة dedent (الصيغة العربية حتى 0.17: «غير ذلك»)
  const wordsOf = (role: string) => tables.info.keywords.filter((k) => k.role === role).flatMap((k) => [k.word, ...k.aliases]);
  const compound = tables.info.compound_keywords.filter((c) => c.dedent).map((c) => c.words.split(" ").slice(0, 2).join("[ \\t]+"));
  const dedentWords = [...wordsOf("else"), ...wordsOf("else_if"), ...compound];
  const dedentLine = dedentWords.length ? new RegExp(`^(?:${dedentWords.join("|")})$`) : null;
  // الأسطر التي يتبعها «else»: شرط (role = "if") أو فرع else_if، تُعرف بدورها عند المجمّع لا باسمها
  const ifWords = wordsOf("if");
  const opensIf = ifWords.length
    ? new RegExp(`^[ \\t]*(?:${[...ifWords, ...wordsOf("else_if"), ...compound].join("|")})(?![^\\s(:])`)
    : null;

  const newlineAndIndent = ({ state, dispatch }: EditorView): boolean => {
    const changes = state.changeByRange((range) => {
      const line = state.doc.lineAt(range.from);
      const before = line.text.slice(0, range.from - line.from);
      let indent = leading(line.text);
      if (indent.length > before.length) indent = before;      // المؤشر داخل المسافة البادئة
      if (endsWithColon(before, comment)) indent += unit;
      const insert = "\n" + indent;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + insert.length),
      };
    });
    dispatch(state.update(changes, { scrollIntoView: true, userEvent: "input" }));
    return true;
  };

  const insertTab = (view: EditorView): boolean => {
    const { state } = view;
    if (state.selection.ranges.some((r) => !r.empty)) return indentMore(view);
    const changes = state.changeByRange((range) => {
      const column = range.from - state.doc.lineAt(range.from).from;
      const insert = " ".repeat(tables.indentUnit - (column % tables.indentUnit));
      return { changes: { from: range.from, insert }, range: EditorSelection.cursor(range.from + insert.length) };
    });
    view.dispatch(state.update(changes, { scrollIntoView: true, userEvent: "input" }));
    return true;
  };

  // عند اكتمال كتابة "غير ذلك" في سطر ما زال بمستوى جسم الشرط: أرجعه إلى مستوى "اذا" المقابل
  const dedentOnElse = EditorView.updateListener.of((update) => {
    if (!dedentLine || !opensIf || !update.docChanged) return;
    if (!update.transactions.some((tr) => tr.isUserEvent("input"))) return;
    const { state } = update;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    if (head !== line.to || !dedentLine.test(line.text.trim())) return;
    const current = leading(line.text).length;
    for (let n = line.number - 1; n >= 1; n--) {
      const candidate = state.doc.line(n).text;
      if (!candidate.trim()) continue;
      const indent = leading(candidate).length;
      if (indent < current && opensIf.test(candidate)) {
        update.view.dispatch({ changes: { from: line.from, to: line.from + current, insert: " ".repeat(indent) } });
        return;
      }
      if (indent === 0) return;       // وصلنا المستوى الأعلى دون شرط مقابل
    }
  });

  return [
    indentUnit.of(unit),
    EditorState.tabSize.of(tables.info.indent.tab_width),
    Prec.high(keymap.of([
      { key: "Enter", run: newlineAndIndent },
      { key: "Tab", run: insertTab, shift: indentLess },
    ])),
    dedentOnElse,
  ];
}
