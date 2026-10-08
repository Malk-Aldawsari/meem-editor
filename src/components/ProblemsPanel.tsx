import React from "react";
import { Problem } from "../language/problems";

interface ProblemsPanelProps {
  problems: Problem[];
  /** الملف المعروض الآن (يُميَّز ما يخصه). */
  activeName: string | null;
  /** يفتح الملف (إن كان من المشروع) وينقل المؤشر إلى الموضع. */
  onOpen: (file: string, line: number, column: number) => void;
  onClose: () => void;
}

const ICON: Record<string, string> = { error: "✖", warning: "⚠" };

/** قائمة المشاكل: كل تشخيص باسم ملفه وموضعه، وتحته المواضع المرتبطة به في ملفات أخرى. */
export const ProblemsPanel: React.FC<ProblemsPanelProps> = ({ problems, activeName, onOpen, onClose }) => (
  <div className="problems-panel" data-testid="problems-panel">
    <div className="terminal-header">
      <span>⚑ المشاكل ({problems.length})</span>
      <span className="header-spacer" />
      <button className="terminal-tool" onClick={onClose}>إخفاء</button>
    </div>
    <div className="problems-list">
      {problems.length === 0 && <div className="problem-empty">لا أخطاء ولا تحذيرات.</div>}
      {problems.map((p, i) => (
        <div key={i} className={`problem problem-${p.diag.severity}`} data-testid="problem" data-file={p.file ?? ""}>
          <div
            className={`problem-main ${p.file ? "problem-link" : ""}`}
            title={p.file ? "افتح الملف عند هذا الموضع" : "ملف من خارج المشروع"}
            onClick={() => p.file && onOpen(p.file, p.diag.line, p.diag.column)}
          >
            <span className="problem-icon">{ICON[p.diag.severity] ?? "ℹ"}</span>
            <span className={`problem-where ${p.file === activeName ? "problem-here" : ""}`}>
              <bdi>{p.label}</bdi> <span dir="ltr">{p.diag.line}:{p.diag.column}</span>
            </span>
            <span className="problem-text">[{p.diag.phase_label}] {p.diag.message}</span>
          </div>
          {p.related.map((r, j) => (
            <div
              key={j}
              className={`problem-related ${r.file ? "problem-link" : ""}`}
              data-testid="problem-related"
              data-file={r.file ?? ""}
              data-line={r.line}
              onClick={() => r.file && onOpen(r.file, r.line, 1)}
            >
              ↳ <span className="problem-where"><bdi>{r.label}</bdi> <span dir="ltr">{r.line}</span></span> {r.note}
            </div>
          ))}
        </div>
      ))}
    </div>
  </div>
);
