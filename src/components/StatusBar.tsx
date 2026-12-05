import React from "react";
import { EnvInfo, RunStatus } from "../types";

interface StatusBarProps {
  projectDir: string | null;
  env: EnvInfo | null;
  status: RunStatus;
  /** عدد أخطاء وتحذيرات الفحص التلقائي (في الملف المعروض وما يرتبط به)؛ null إن لم يُفحص بعد. */
  problems: { errors: number; warnings: number } | null;
  /** الملف الرئيسي (آخر ما شُغّل)، إن وُجد. */
  mainFile: string | null;
  onToggleProblems: () => void;
}

/** آخر أجزاء المسار للعرض المختصر؛ المسار الكامل يظهر عند المرور بالمؤشر. */
function shortPath(path: string, parts: number): string {
  const pieces = path.split(/[\\/]/).filter(Boolean);
  return pieces.length <= parts ? path : "…/" + pieces.slice(-parts).join("/");
}

const SOURCE_LABEL: Record<string, string> = { bundled: "bundled", custom: "custom" };

export const StatusBar: React.FC<StatusBarProps> = ({ projectDir, env, status, problems, mainFile, onToggleProblems }) => (
  <footer className="status-bar" data-testid="status-bar">
    <span className={`status-chip status-${status.kind}`} data-testid="run-status" data-kind={status.kind}>
      {status.label}
    </span>
    <span className="status-item" title={projectDir ?? ""}>
      📂 <span dir="ltr">{projectDir ? shortPath(projectDir, 2) : "No folder open"}</span>
    </span>
    {problems !== null && <ProblemsChip {...problems} onClick={onToggleProblems} />}
    {mainFile && (
      <span className="status-item" title="The main file: the last file run. What it imports is checked with it." data-testid="main-file">
        ▶ <bdi>{mainFile}</bdi>
      </span>
    )}
    <span className="header-spacer" />
    {env === null ? (
      <span className="status-item">…</span>
    ) : env.checking ? (
      <span className="status-item" data-testid="env-info" data-ok="checking" title="The compiler's self-check is running in the background; checking and running wait for it">
        ⏳ Checking the compiler…
      </span>
    ) : env.error ? (
      <span className="status-item status-env-error" data-testid="env-info" data-ok="false" title={env.error}>
        ⚠ {env.missing
          ? (env.source === "custom" ? "The custom compiler is missing" : env.origin === "resources" ? "Damaged: the bundled compiler is missing" : "No compiler bundle (development copy): the command is in the bar above")
          : env.error.split("\n")[0]}
      </span>
    ) : (
      <span className="status-item" data-testid="env-info" data-ok="true" data-source={env.source} data-origin={env.origin} title={`${env.meem}\n${env.self_test}`}>
        ✓ <span dir="ltr">meem {env.build || env.version}</span> ({SOURCE_LABEL[env.source] ?? env.source}) · working · contract {env.contract} ·
        Python {env.python} · llvmlite {env.llvmlite}
      </span>
    )}
  </footer>
);

function ProblemsChip({ errors, warnings, onClick }: { errors: number; warnings: number; onClick: () => void }) {
  const kind = errors ? "errors" : warnings ? "warnings" : "clean";
  return (
    <span
      className={`status-chip problems-${kind} problems-toggle`}
      role="button"
      title="Show or hide the problems list"
      onClick={onClick}
      data-testid="problems" data-errors={errors} data-warnings={warnings}
    >
      {errors === 0 && warnings === 0 ? "✓ No errors" : `✖ ${errors}  ⚠ ${warnings}`}
    </span>
  );
}
