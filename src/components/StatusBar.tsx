import React from "react";
import { EnvInfo, RunStatus } from "../types";

interface StatusBarProps {
  projectDir: string | null;
  env: EnvInfo | null;
  status: RunStatus;
}

const SOURCE_LABEL: Record<string, string> = {
  env: "بيئة .env",
  path: "من PATH",
  custom: "من الإعدادات",
};

export const StatusBar: React.FC<StatusBarProps> = ({ projectDir, env, status }) => (
  <footer className="status-bar" data-testid="status-bar">
    <span className={`status-chip status-${status.kind}`} data-testid="run-status" data-kind={status.kind}>
      {status.label}
      {status.code !== null && ` (رمز الخروج ${status.code})`}
    </span>
    <span className="status-item" title={projectDir ?? ""}>📂 {projectDir ?? "لم يُفتح مجلد"}</span>
    <span className="header-spacer" />
    {env === null ? (
      <span className="status-item">…</span>
    ) : env.error ? (
      <span className="status-item status-env-error" data-testid="env-info" title={env.interpreter}>
        ⚠ {env.error}
      </span>
    ) : (
      <span className="status-item" data-testid="env-info" title={env.interpreter}>
        🐍 {env.interpreter} ({SOURCE_LABEL[env.source] ?? env.source}) · Python {env.python_version} · llvmlite{" "}
        {env.llvmlite_version}
      </span>
    )}
  </footer>
);
