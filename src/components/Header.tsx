import React from "react";

interface HeaderProps {
  fileName: string;
  dirty: boolean;
  hasProject: boolean;
  isRunning: boolean;
  onOpenFolder: () => void;
  onNewFile: () => void;
  onSave: () => void;
  onRun: () => void;
  onStop: () => void;
  onSettings: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  fileName, dirty, hasProject, isRunning,
  onOpenFolder, onNewFile, onSave, onRun, onStop, onSettings,
}) => (
  <header className="app-header">
    <button className="btn" onClick={onOpenFolder} data-testid="open-folder">📂 فتح مجلد</button>
    <button className="btn" onClick={onNewFile} disabled={!hasProject} data-testid="new-file">📄 ملف جديد</button>
    <button className="btn" onClick={onSave} disabled={!fileName || !dirty} title="Ctrl+S" data-testid="save">
      💾 حفظ
    </button>
    {isRunning ? (
      <button className="btn btn-stop" onClick={onStop} data-testid="stop">■ إيقاف</button>
    ) : (
      <button className="btn btn-run" onClick={onRun} disabled={!fileName} data-testid="run">▶ تشغيل</button>
    )}
    <span className="header-file" data-testid="header-file">
      {fileName ? (
        <>
          {dirty && <span className="dirty-dot" title="تعديلات غير محفوظة">● </span>}
          {fileName}
          {dirty && <span className="dirty-label"> (غير محفوظ)</span>}
        </>
      ) : (
        "لا يوجد ملف محدد"
      )}
    </span>
    <span className="header-spacer" />
    <button className="btn btn-quiet" onClick={onSettings} data-testid="settings">⚙ الإعدادات</button>
  </header>
);
