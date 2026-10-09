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
  /** الإدخال الجاهز (ملف .in) للملف المعروض: فتح نافذته، وهل فيه محتوى. */
  onPreset: () => void;
  hasPreset: boolean;
  terminalHidden: boolean;
  onToggleTerminal: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  fileName, dirty, hasProject, isRunning, canFix, fixing, warnings, onFix,
  onOpenFolder, onNewFile, onSave, onRun, onStop, onSettings, onPreset, hasPreset, terminalHidden, onToggleTerminal,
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
    {canFix && (
      <button
        className={`btn ${warnings > 0 ? "btn-fix" : "btn-quiet"}`}
        onClick={onFix}
        disabled={!fileName || fixing}
        title="يحوّل الصيغ القديمة إلى الجديدة في المحرر (المجمّع --fix على نسخة مؤقتة). لا يُكتب شيء على القرص، و Ctrl+Z يتراجع."
        data-testid="fix"
      >
        🛠 {fixing ? "جارٍ الإصلاح…" : "إصلاح الصيغة القديمة"}
      </button>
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
    <button className="btn btn-quiet" onClick={onPreset} disabled={!fileName} title="إدخال جاهز يُوجَّه إلى البرنامج عند التشغيل" data-testid="preset-toggle">
      ⌨ إدخال جاهز{hasPreset ? " ●" : ""}
    </button>
    <button
      className={`btn ${terminalHidden ? "" : "btn-quiet"}`} onClick={onToggleTerminal} disabled={!hasProject}
      title="إظهار الطرفية أو إخفاؤها (Ctrl+`)" data-testid="toggle-terminal"
    >{terminalHidden ? "⌨ إظهار الطرفية" : "⌨"}</button>
    <button className="btn btn-quiet" onClick={onSettings} title="الإعدادات" data-testid="settings">⚙</button>
  </header>
);
