import React from "react";
import { EnvInfo, RunStatus } from "../types";
import { CompilerDiagnostic } from "../language/diagnostics";

interface StatusBarProps {
  projectDir: string | null;
  env: EnvInfo | null;
  status: RunStatus;
  /** نتيجة الفحص التلقائي للملف المعروض؛ null إن لم يُفحص بعد. */
  problems: CompilerDiagnostic[] | null;
}

/** آخر أجزاء المسار للعرض المختصر؛ المسار الكامل يظهر عند المرور بالمؤشر. */
function shortPath(path: string, parts: number): string {
  const pieces = path.split(/[\\/]/).filter(Boolean);
  return pieces.length <= parts ? path : "…/" + pieces.slice(-parts).join("/");
}

const SOURCE_LABEL: Record<string, string> = {
  env: "بيئة .env",
  path: "من PATH",
  custom: "من الإعدادات",
};

export const StatusBar: React.FC<StatusBarProps> = ({ projectDir, env, status, problems }) => (
  <footer className="status-bar" data-testid="status-bar">
    <span className={`status-chip status-${status.kind}`} data-testid="run-status" data-kind={status.kind}>
      {status.label}
      {status.code !== null && ` (رمز الخروج ${status.code})`}
    </span>
    <span className="status-item" title={projectDir ?? ""}>
      📂 <span dir="ltr">{projectDir ? shortPath(projectDir, 2) : "لم يُفتح مجلد"}</span>
    </span>
    {problems !== null && <ProblemsChip problems={problems} />}
    <span className="header-spacer" />
    {env === null ? (
      <span className="status-item">…</span>
    ) : env.error ? (
      <span className="status-item status-env-error" data-testid="env-info" title={env.interpreter}>
        ⚠ {env.error}
      </span>
    ) : (
      <span className="status-item" data-testid="env-info" title={env.interpreter}>
        🐍 <span dir="ltr">{shortPath(env.interpreter, 3)}</span> ({SOURCE_LABEL[env.source] ?? env.source}) ·
        Python {env.python_version} · llvmlite {env.llvmlite_version}
      </span>
    )}
  </footer>
);

function ProblemsChip({ problems }: { problems: CompilerDiagnostic[] }) {
  const errors = problems.filter((p) => p.severity === "error").length;
  const warnings = problems.length - errors;
  const kind = errors ? "errors" : warnings ? "warnings" : "clean";
  return (
    <span className={`status-chip problems-${kind}`} data-testid="problems" data-errors={errors} data-warnings={warnings}>
      {errors === 0 && warnings === 0 ? "✓ لا أخطاء" : `✖ ${errors}  ⚠ ${warnings}`}
    </span>
  );
}
