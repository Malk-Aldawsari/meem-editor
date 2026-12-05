// اتجاه النص داخل الشيفرة الإنجليزية (منذ 0.6.0، ميم 0.18): الشيفرة يسارية، والنص العربي داخل علامتي التنصيص أو في
// تعليق يُعرض صحيحاً بعزل كل نص (أو تعليق) فيه حرف يميني في مدى مستقل باتجاه تلقائي (dir=auto): يُقرأ من اليمين في
// داخله، ولا يختلط بما حوله، فلا يتبادل نصان عربيان موضعيهما حول عامل بينهما:  "مرحبا" + "عالم".
import { syntaxTree } from "@codemirror/language";
import { Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate } from "@codemirror/view";

/** قطعة من سطر: مداها ونصها، وفئتها في شجرة التلوين. */
export interface BidiToken { from: number; to: number; text: string; kind: string }

/** حرف قوي الاتجاه يميني (عربي، عبري...). */
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/** هل القطعة نص أو رمز أو تعليق؟ (فئات التلوين: langString وlangEscape وlangCharacter وlangComment) */
const isText = (kind: string) => /String|Escape|Character|Comment/.test(kind);

/**
 * المديات المعزولة في سطر: كل سلسلة متصلة من قطع النص (نص وصيغه، أو تعليق) فيها حرف يميني مدى واحد. ما سواها
 * (الأسماء والكلمات والعوامل) يبقى في تدفق السطر اليساري.
 */
export function isolatesOf(tokens: BidiToken[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let run: { from: number; to: number; rtl: boolean } | null = null;
  const flush = () => {
    if (run?.rtl) out.push({ from: run.from, to: run.to });
    run = null;
  };
  for (let token of tokens) {
    if (!isText(token.kind)) {
      flush();
      continue;
    }
    // التعليق: علامته (// أو /// أو /* أو #!) جزء من الشيفرة اليسارية، والمعزول نصه بعدها فقط
    if (/Comment/.test(token.kind)) {
      const marker = /^(?:\/\/\/?|\/\*+|#!)?\s*/.exec(token.text)![0].length;
      const end = /\s*\*+\/$/.exec(token.text.slice(marker))?.[0].length ?? 0;
      if (marker || end) token = { ...token, from: token.from + marker, to: token.to - end, text: token.text.slice(marker, token.text.length - end) };
      if (token.from >= token.to) continue;
    }
    if (run && run.to === token.from) {
      run.to = token.to;
      run.rtl ||= RTL.test(token.text);
    } else {
      flush();
      run = { from: token.from, to: token.to, rtl: RTL.test(token.text) };
    }
  }
  flush();
  return out;
}

const isolate = Decoration.mark({ class: "cm-bidi-text", attributes: { dir: "auto" }, bidiIsolate: null });

function build(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const { doc } = view.state;
  const tree = syntaxTree(view.state);
  for (const range of view.visibleRanges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.to).number;
    for (let n = first; n <= last; n++) {
      const line = doc.line(n);
      if (line.length === 0 || !RTL.test(line.text)) continue;
      const tokens: BidiToken[] = [];
      tree.iterate({
        from: line.from, to: line.to,
        enter: (node) => {
          if (node.node.firstChild) return;                          // ليست ورقة
          const from = Math.max(node.from, line.from);
          const to = Math.min(node.to, line.to);
          if (to <= from) return;
          tokens.push({ from, to, text: doc.sliceString(from, to), kind: node.name });
        },
      });
      for (const iso of isolatesOf(tokens)) builder.add(iso.from, iso.to, isolate);
    }
  }
  return builder.finish();
}

/** عزل النصوص والتعليقات اليمينية في المحرر (للملفات المصدرية). */
export function bidiIsolation(): Extension {
  const plugin = ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = build(update.view);
      }
    }
  }, { decorations: (value) => value.decorations });
  return [plugin, EditorView.bidiIsolatedRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none)];
}
