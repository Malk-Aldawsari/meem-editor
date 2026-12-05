import React from "react";

interface HeaderProps {
  fileName: string;
  dirty: boolean;
  hasProject: boolean;
  isRunning: boolean;
  /** هل يدعم المجمّع الحالي --fix؟ وهل يجري إصلاح الآن؟ وكم تحذيراً في الملف المعروض؟ */
  canFix: boolean;
  fixing: boolean;
  warnings: number;
  onFix: () => void;
  onOpenFolder: () => void;
  onNewFile: () => void;
  onSave: () => void;
  onRun: () => void;
  onStop: () => void;
  onSettings: () => void;
  onAbout: () => void;
  onShortcuts: () => void;
  /** الإدخال الجاهز (ملف .in) للملف المعروض: فتح نافذته، وهل فيه محتوى. */
  onPreset: () => void;
  hasPreset: boolean;
  /** هل المعروض ملف مصدري (.م)؟ وما الذي يشغّله زر التشغيل (الملف الرئيسي للمشروع إن عُيّن، وإلا المعروض). */
  isSource: boolean;
  runTarget: string | null;
  /** «تشغيل سريع (--release)»: null إن لم يعلنه المجمّع، وإلا هل هو مفعّل. */
  fastRun: boolean | null;
  onToggleFastRun: () => void;
  /** أمر «بناء» (ملف تنفيذي مستقل): لا يظهر إلا إن أعلن المجمّع دعمه. */
  canBuild: boolean;
  onBuild: () => void;
  terminalHidden: boolean;
  onToggleTerminal: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  fileName, dirty, hasProject, isRunning, canFix, fixing, warnings, onFix,
  onOpenFolder, onNewFile, onSave, onRun, onStop, onSettings, onAbout, onShortcuts, onPreset, hasPreset, isSource, runTarget, fastRun, onToggleFastRun, canBuild, onBuild, terminalHidden, onToggleTerminal,
}) => (
  <header className="app-header">
    <button className="btn" onClick={onOpenFolder} data-testid="open-folder">📂 Open folder</button>
    <button className="btn" onClick={onNewFile} disabled={!hasProject} data-testid="new-file">📄 New file</button>
    <button className="btn" onClick={onSave} disabled={!fileName || !dirty} title="Ctrl+S" data-testid="save">
      💾 Save
    </button>
    {isRunning ? (
      <button className="btn btn-stop" onClick={onStop} data-testid="stop">■ Stop</button>
    ) : (
      <button
        className="btn btn-run" onClick={onRun} disabled={!runTarget} data-testid="run"
        title={runTarget ? `Saves, then runs: ${runTarget}` : "Open a .me file or set a main file for the project"}
      >▶ Run</button>
    )}
    {fastRun !== null && (
      <label
        className={`fast-run ${fastRun ? "on" : ""}`} data-testid="fast-run"
        title={"Fast run for measuring: passes --release, that is, without the memory checker. Faster and lighter, but a use after free becomes undefined behaviour" +
          " (a wrong result or a crash) instead of a clear error. The default (off) runs as meem does: with the checker."}
      >
        <input type="checkbox" checked={fastRun} onChange={onToggleFastRun} disabled={isRunning} data-testid="fast-run-toggle" />
        Fast run (<span>--release</span>)
      </label>
    )}
    {canBuild && (
      <button
        className="btn btn-quiet" onClick={onBuild} disabled={!runTarget || isRunning} data-testid="build"
        title={runTarget ? `Builds a standalone executable from: ${runTarget} (runs without Meem)` : "Open a .me file or set a main file for the project"}
      >🔨 Build</button>
    )}
    {canFix && (
      <button
        className={`btn ${warnings > 0 ? "btn-fix" : "btn-quiet"}`}
        onClick={onFix}
        disabled={!isSource || fixing}
        title="Turns old forms into the new ones in the editor (the compiler's --fix on a temporary copy). Nothing is written to disk, and Ctrl+Z undoes it."
        data-testid="fix"
      >
        🛠 {fixing ? "Fixing…" : "Fix old syntax"}
      </button>
    )}
    <span className="header-file" data-testid="header-file">
      {fileName ? (
        <>
          {dirty && <span className="dirty-dot" title="Unsaved changes">● </span>}
          {fileName}
          {dirty && <span className="dirty-label"> (unsaved)</span>}
        </>
      ) : (
        "No file selected"
      )}
    </span>
    <button className="btn btn-quiet" onClick={onPreset} disabled={!isSource} title="Preset input fed to the program when it runs" data-testid="preset-toggle">
      ⌨ Preset input{hasPreset ? " ●" : ""}
    </button>
    <button
      className={`btn ${terminalHidden ? "" : "btn-quiet"}`} onClick={onToggleTerminal} disabled={!hasProject}
      title="Show or hide the terminal (Ctrl+`)" data-testid="toggle-terminal"
    >{terminalHidden ? "⌨ Show terminal" : "⌨"}</button>
    <button className="btn btn-quiet" onClick={onSettings} title="Settings" data-testid="settings">⚙</button>
    <button className="btn btn-quiet" onClick={onShortcuts} title="Keyboard shortcuts (F1)" data-testid="shortcuts">⌘</button>
    <button className="btn btn-quiet" onClick={onAbout} title="About the editor: versions and component licenses" data-testid="about">ℹ</button>
  </header>
);
