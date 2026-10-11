// اتجاه الشيفرة داخل المحرر، بالطريقة التي يعرض بها موقع ميم الشيفرة (meemlang/src/lib/ec-bidi.mjs و site.css):
// السطر فقرة من اليمين، وكل قطعة (token) معزولة عن جاراتها (unicode-bidi: isolate)، فترتيب القطع دائماً من اليمين
// وداخل القطعة اتجاهها هي. «10-3» تُعرض كما كُتبت (10 ثم - ثم 3 من اليمين) لا كعدد لاتيني واحد.
// الاستثناء الوحيد، كما في الموقع: السالب الملتصق بعدد («-5») يُضم إليه في قطعة واحدة يسارية.
// العزل يُعلَن لـ CodeMirror نفسه (bidiIsolatedRanges)، فحركة المؤشر والتحديد تطابقان ما يُرسم.
import { syntaxTree } from "@codemirror/language";
import { Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, Direction, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { LanguageTables } from "./info";

/** قطعة من سطر: مداها ونصها، وهل هي عامل أو عدد (لقاعدة السالب). */
export interface BidiToken { from: number; to: number; text: string; operator: boolean; number: boolean }
/** مدى معزول واتجاهه. */
export interface Isolate { from: number; to: number; ltr: boolean }

/** «-» سالب (لا طرح) إن جاء أول السطر، أو بعد رمز ليس معامَلاً، أو بعد كلمة مفتاحية. (قاعدة الموقع نفسها.) */
export function isUnaryMinus(before: string, keywords: Set<string>): boolean {
  const s = before.trimEnd();
  if (s === "" || /[=(\[{,:<>!+\-*/%.]$/.test(s)) return true;
  return keywords.has(s.split(/[\s()[\]{},:]+/).pop() ?? "");
}

/**
 * المديات المعزولة لقطع سطر واحد. lineText نص السطر و lineFrom بدايته في المستند.
 * كل قطعة مدى من اليمين؛ والعامل المنتهي بـ «-» الملتصق بعدد بعده، في موضع سالب، يُضم إلى العدد في مدى يساري.
 */
export function isolatesOf(tokens: BidiToken[], lineText: string, lineFrom: number, keywords: Set<string>): Isolate[] {
  const out: Isolate[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const next = tokens[i + 1];
    if (token.operator && token.text.endsWith("-") && next?.number && next.from === token.to
      && isUnaryMinus(lineText.slice(0, token.to - 1 - lineFrom), keywords)) {
      if (token.to - 1 > token.from) out.push({ from: token.from, to: token.to - 1, ltr: false });
      out.push({ from: token.to - 1, to: next.to, ltr: true });
      i++;
      continue;
    }
    out.push({ from: token.from, to: token.to, ltr: false });
  }
  return out;
}

const rtlMark = Decoration.mark({ class: "cm-bidi-token", bidiIsolate: Direction.RTL });
const ltrMark = Decoration.mark({ class: "cm-bidi-token cm-bidi-ltr", bidiIsolate: Direction.LTR });

/** قطع الأسطر المرئية من شجرة التلوين (كل ورقة فيها قطعة). */
function build(view: EditorView, keywords: Set<string>): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  const tree = syntaxTree(view.state);
  for (const range of view.visibleRanges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.to).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      if (line.length === 0) continue;
      const tokens: BidiToken[] = [];
      tree.iterate({
        from: line.from, to: line.to,
        enter: (node) => {
          if (node.node.firstChild) return;                          // ليست ورقة
          const from = Math.max(node.from, line.from);
          const to = Math.min(node.to, line.to);
          if (to <= from) return;
          tokens.push({ from, to, text: doc.sliceString(from, to), operator: /Operator/.test(node.name), number: /Number/.test(node.name) });
        },
      });
      for (const iso of isolatesOf(tokens, line.text, line.from, keywords)) builder.add(iso.from, iso.to, iso.ltr ? ltrMark : rtlMark);
    }
  }
  return builder.finish();
}

/** عزل قطع الشيفرة في المحرر (للملفات المصدرية). */
export function bidiIsolation(tables: LanguageTables): Extension {
  const keywords = new Set(tables.keywords.keys());
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view, keywords); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = build(update.view, keywords);
      }
    }
  }, { decorations: (value) => value.decorations });
  return [plugin, EditorView.bidiIsolatedRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none)];
}
