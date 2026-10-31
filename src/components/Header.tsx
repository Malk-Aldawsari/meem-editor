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
    <button className="btn" onClick={onOpenFolder} data-testid="open-folder">📂 فتح مجلد</button>
    <button className="btn" onClick={onNewFile} disabled={!hasProject} data-testid="new-file">📄 ملف جديد</button>
    <button className="btn" onClick={onSave} disabled={!fileName || !dirty} title="Ctrl+S" data-testid="save">
      💾 حفظ
    </button>
    {isRunning ? (
      <button className="btn btn-stop" onClick={onStop} data-testid="stop">■ إيقاف</button>
    ) : (
      <button
        className="btn btn-run" onClick={onRun} disabled={!runTarget} data-testid="run"
        title={runTarget ? `يحفظ ثم يشغّل: ${runTarget}` : "افتح ملف .م أو عيّن ملفاً رئيسياً للمشروع"}
      >▶ تشغيل</button>
    )}
    {fastRun !== null && (
      <label
        className={`fast-run ${fastRun ? "on" : ""}`} data-testid="fast-run"
        title={"تشغيل سريع للقياس: يمرّر --release، أي بلا كاشف الذاكرة. أسرع وأخف، لكن الاستعمال بعد التحرير يصير سلوكاً غير معرَّف" +
          " (ناتج خاطئ أو سقوط) بدل خطأ واضح. الافتراضي (غير مفعّل) يشغّل كما يفعل meem: بالكاشف."}
      >
        <input type="checkbox" checked={fastRun} onChange={onToggleFastRun} disabled={isRunning} data-testid="fast-run-toggle" />
        تشغيل سريع (<span dir="ltr">--release</span>)
      </label>
    )}
    {canBuild && (
      <button
        className="btn btn-quiet" onClick={onBuild} disabled={!runTarget || isRunning} data-testid="build"
        title={runTarget ? `يبني ملفاً تنفيذياً مستقلاً من: ${runTarget} (يعمل بلا ميم)` : "افتح ملف .م أو عيّن ملفاً رئيسياً للمشروع"}
      >🔨 بناء</button>
    )}
    {canFix && (
      <button
        className={`btn ${warnings > 0 ? "btn-fix" : "btn-quiet"}`}
        onClick={onFix}
        disabled={!isSource || fixing}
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
    <button className="btn btn-quiet" onClick={onPreset} disabled={!isSource} title="إدخال جاهز يُوجَّه إلى البرنامج عند التشغيل" data-testid="preset-toggle">
      ⌨ إدخال جاهز{hasPreset ? " ●" : ""}
    </button>
    <button
      className={`btn ${terminalHidden ? "" : "btn-quiet"}`} onClick={onToggleTerminal} disabled={!hasProject}
      title="إظهار الطرفية أو إخفاؤها (Ctrl+`)" data-testid="toggle-terminal"
    >{terminalHidden ? "⌨ إظهار الطرفية" : "⌨"}</button>
    <button className="btn btn-quiet" onClick={onSettings} title="الإعدادات" data-testid="settings">⚙</button>
    <button className="btn btn-quiet" onClick={onShortcuts} title="اختصارات لوحة المفاتيح (F1)" data-testid="shortcuts">⌘</button>
    <button className="btn btn-quiet" onClick={onAbout} title="حول المحرر: الإصدارات ورخص المكوّنات" data-testid="about">ℹ</button>
  </header>
);
