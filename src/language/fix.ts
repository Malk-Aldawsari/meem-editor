// تطبيق ناتج «إصلاح الصيغة القديمة» على المحرر: تعديل واحد يُتراجع عنه بضغطة Ctrl+Z واحدة.
import { ChangeSpec, EditorState, TransactionSpec } from "@codemirror/state";

/** أصغر استبدال يحوّل before إلى after (ما اتفق في أوله وآخره يبقى، فيبقى المؤشر والتمرير قربه). */
export function minimalChange(before: string, after: string): ChangeSpec | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
    endBefore--;
    endAfter--;
  }
  return { from: start, to: endBefore, insert: after.slice(start, endAfter) };
}

/** معاملة واحدة تستبدل نص المحرر بالنص المصحَّح؛ null إن لم يتغير شيء. */
export function fixTransaction(state: EditorState, fixed: string): TransactionSpec | null {
  const changes = minimalChange(state.doc.toString(), fixed);
  return changes ? { changes, userEvent: "input.fix", scrollIntoView: true } : null;
}
