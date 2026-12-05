import React, { useMemo, useState } from "react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { invoke } from "@tauri-apps/api/core";
import { PROBLEMS_SHOWN, Problem, RELATED_LABEL, errorPageUrl, groupProblems, oneLine, splitSourceLine } from "../language/problems";

interface ProblemsPanelProps {
  problems: Problem[];
  /** الملف المعروض الآن (يُميَّز ما يخصه). */
  activeName: string | null;
  /** يفتح الملف (إن كان من المشروع) وينقل المؤشر إلى الموضع. */
  onOpen: (file: string, line: number, column: number) => void;
  onClose: () => void;
  /** ارتفاع اللوحة بالبكسل (يُسحب فاصلها العلوي)، وهل هي مطوية إلى شريطها. */
  height: number;
  collapsed: boolean;
  onResizeStart: (e: React.MouseEvent) => void;
  onToggleCollapse: () => void;
}

const ICON: Record<string, string> = { error: "✖", warning: "⚠" };

/**
 * قائمة المشاكل المضغوطة: سطر واحد لكل مشكلة (رمز الخطورة، الملف:سطر:عمود، النص مقتطعاً)، والمتكرر صف واحد
 * بعدّاد. التفاصيل (النص كاملاً، السطر المصدري وموضع الخطأ فيه، التلميح، الملاحظات، المواضع المرتبطة، وكل
 * مواضع المتكرر) تظهر تحت الصف عند النقر عليه، والنص الكامل في تلميح عند المرور. فوق حدّ معيّن يُعرض الأول
 * مع زر «عرض الكل».
 */
export const ProblemsPanel: React.FC<ProblemsPanelProps> = ({
  problems, activeName, onOpen, onClose, height, collapsed, onResizeStart, onToggleCollapse,
}) => {
  const groups = useMemo(() => groupProblems(problems), [problems]);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? groups : groups.slice(0, PROBLEMS_SHOWN);
  const errors = problems.filter((p) => p.diag.severity === "error").length;
  const warnings = problems.length - errors;

  return (
    <div className={`problems-panel ${collapsed ? "collapsed" : ""}`} style={collapsed ? undefined : { height }} data-testid="problems-panel">
      {!collapsed && <div className="problems-splitter" role="separator" title="Drag to change the height of the problems list" onMouseDown={onResizeStart} data-testid="problems-splitter" />}
      <div className="terminal-header problems-header" onDoubleClick={onToggleCollapse}>
        <button className="terminal-tool" onClick={onToggleCollapse} title={collapsed ? "Show the list" : "Collapse the list"} data-testid="problems-collapse">
          {collapsed ? "▸" : "▾"}
        </button>
        <span data-testid="problems-title">
          ⚑ Problems: <span className="problem-error"><span className="problem-icon">✖</span> {errors}</span>{" "}
          <span className="problem-warning"><span className="problem-icon">⚠</span> {warnings}</span>
          {groups.length !== problems.length && <span className="problems-note"> · {groups.length} rows after grouping repeats</span>}
        </span>
        <span className="header-spacer" />
        <button className="terminal-tool" onClick={onClose}>Hide</button>
      </div>
      {!collapsed && (
        <div className="problems-list" data-testid="problems-list">
          {problems.length === 0 && <div className="problem-empty">No errors or warnings.</div>}
          {shown.map((group) => {
            const p = group.first;
            const expanded = open === group.key;
            const text = oneLine(p.diag.message);
            return (
              <div
                key={group.key} className={`problem problem-${p.diag.severity} ${expanded ? "open" : ""}`}
                data-testid="problem" data-file={p.file ?? ""} data-count={group.items.length} data-id={p.diag.id ?? undefined}
              >
                <div
                  className={`problem-main ${p.file ? "problem-link" : ""}`}
                  title={`[${p.diag.phase_label}${p.diag.id ? ` ${p.diag.id}` : ""}] ${text}${p.diag.hint ? `\nhint: ${oneLine(p.diag.hint)}` : ""}\n(click for details${p.file ? " and to go to the location" : ""})`}
                  onClick={() => {
                    setOpen(expanded ? null : group.key);
                    if (p.file && p.diag.line > 0) onOpen(p.file, p.diag.line, p.diag.column);
                  }}
                >
                  <span className="problem-icon">{ICON[p.diag.severity] ?? "ℹ"}</span>
                  <span className={`problem-where ${p.file === activeName ? "problem-here" : ""}`}>
                    {/* تشخيص بلا موضع (فشل الربط عند البناء): الملف وحده */}
                    <bdi>{p.label}</bdi>{p.diag.line > 0 && <>:<span dir="ltr">{p.diag.line}:{p.diag.column}</span></>}
                  </span>
                  {p.diag.id && <MessageId id={p.diag.id} />}
                  {group.items.length > 1 && <span className="problem-count" title="The same problem in more than one place">×{group.items.length}</span>}
                  <span className="problem-text">{text}</span>
                  {/* خطأ تشغيل (E0429/E0430): موضعا الإنشاء والتحرير ظاهران في الصف نفسه، وكلٌّ رابط إلى سطره */}
                  {p.diag.phase === "runtime" && p.related.length > 0 && (
                    <span className="problem-inline-related" data-testid="problem-runtime-related">
                      {p.related.map((r, j) => (
                        <span
                          key={j} className={`problem-place ${r.file && r.line > 0 ? "problem-link" : ""}`} data-kind={r.kind}
                          onClick={(e) => { e.stopPropagation(); if (r.file && r.line > 0) onOpen(r.file, r.line, 1); }}
                        >
                          {RELATED_LABEL[r.kind] ?? r.kind}{" "}
                          {r.file === p.file ? <>line <span>{r.line}</span></> : <><bdi>{r.label}</bdi>:<span dir="ltr">{r.line}</span></>}
                        </span>
                      ))}
                    </span>
                  )}
                </div>
                {expanded && <Details group={group} onOpen={onOpen} />}
              </div>
            );
          })}
          {groups.length > shown.length && (
            <button className="problems-more" onClick={() => setAll(true)} data-testid="problems-show-all">
              Show all ({groups.length}) — showing the first {shown.length}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

function Details({ group, onOpen }: { group: ProblemGroup; onOpen: ProblemsPanelProps["onOpen"] }) {
  const p = group.first;
  const d = p.diag;
  const source = d.source_line ? splitSourceLine(d.source_line, d.column, d.length) : null;
  return (
    <div className="problem-details" data-testid="problem-details">
      <div className="problem-full">[{d.phase_label}{d.id ? ` ${d.id}` : ""}] {d.message}</div>
      {source && (
        <div className="problem-source" dir="auto" title="The line as the compiler saw it, with the error's location marked">
          {source[0]}<mark>{source[1] || " "}</mark>{source[2]}
        </div>
      )}
      {d.hint && <div className="problem-hint">hint: {d.hint}</div>}
      {(d.notes ?? []).map((note, j) => <div key={`n${j}`} className="problem-related">{note}</div>)}
      {p.related.map((r, j) => (
        <div
          key={j}
          className={`problem-related ${r.file && r.line > 0 ? "problem-link" : ""}`}
          data-testid="problem-related" data-file={r.file ?? ""} data-line={r.line} data-kind={r.kind}
          onClick={() => r.file && r.line > 0 && onOpen(r.file, r.line, Math.max(1, r.column))}
        >
          ↳ {RELATED_LABEL[r.kind] ?? r.kind}:{" "}
          <span className="problem-where"><bdi>{r.label}</bdi>{r.line > 0 && <>:<span dir="ltr">{r.line}:{r.column}</span></>}</span>
        </div>
      ))}
      {group.items.length > 1 && (
        <div className="problem-positions">
          Locations ({group.items.length}):{" "}
          {group.items.map((item, j) => (
            <span
              key={j} className={`problem-where ${item.file ? "problem-link" : ""}`} data-testid="problem-position"
              onClick={() => item.file && onOpen(item.file, item.diag.line, item.diag.column)}
            ><span dir="ltr">{item.diag.line}:{item.diag.column}</span></span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * معرّف الرسالة الثابت من المجمّع (E0138)، وزر ينسخه، وزر «شرح» يفتح صفحتها في فهرس الأخطاء على meemlang.org في
 * المتصفح الافتراضي (بنقر المستخدم وحده؛ والأمر في Rust لا يفتح غير هذا النطاق). لا يتغير المعرّف بتحسين نص الرسالة.
 */
function MessageId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const url = errorPageUrl(id);
  return (
    <span className="problem-id" onClick={(e) => e.stopPropagation()}>
      <code dir="ltr" data-testid="problem-id" title="The message's fixed ID: it does not change when the text is improved">{id}</code>
      <button
        className="problem-copy" title={`Copy the ID ${id}`} data-testid="problem-copy-id"
        onClick={() => void writeText(id).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => undefined)}
      >{copied ? "✓" : "⧉"}</button>
      {url && (
        <button
          className="problem-help" title={`The page for ${id} in the error index (meemlang.org, in the browser)`} data-testid="problem-help"
          onClick={() => void invoke("open_site_url", { url }).catch(() => undefined)}
        >Explain</button>
      )}
    </span>
  );
}

type ProblemGroup = ReturnType<typeof groupProblems>[number];
