import React, { memo, useEffect, useRef, useState } from "react";
import { OutputBlock } from "../types";
import { findLocations } from "../language/diagnostics";

/** file = null: الموضع في ملف التشغيل نفسه. */
type Jump = (file: string | null, line: number, column: number) => void;

/** نص المخرجات مع جعل مواضع الكود («سطر N:M»، «ملف.م:N:M»، «ملف.م، سطر N») روابط تنقل المؤشر إليها. */
function withLocationLinks(text: string, onJump: Jump, extension: string, loose: boolean): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  let last = 0;
  for (const loc of findLocations(text, extension, loose)) {
    if (loc.index > last) parts.push(text.slice(last, loc.index));
    parts.push(
      <span
        key={loc.index}
        className="out-link"
        role="link"
        title="انتقل إلى هذا الموضع في المحرر"
        data-file={loc.file ?? ""}
        data-line={loc.line}
        data-column={loc.column}
        onClick={() => onJump(loc.file, loc.line, loc.column)}
      >
        {text.slice(loc.index, loc.index + loc.length)}
      </span>,
    );
    last = loc.index + loc.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** كتلة أسطر؛ memo يمنع إعادة رسم الكتل التي لم تتغير عند وصول مخرجات جديدة. */
const Block = memo(({ block, onJump, extension }: { block: OutputBlock; onJump: Jump; extension: string }) => (
  <div className="out-block">
    {block.segs.map((s, i) => (
      <span key={i} className={`seg seg-${s.kind}`}>
        {s.kind === "stdin" || s.kind === "system" ? s.text : withLocationLinks(s.text, onJump, extension, s.kind === "stderr")}
      </span>
    ))}
  </div>
));

interface TerminalProps {
  /** امتداد الملفات المصدرية (من وصف المجمّع): به تُعرف أسماء الملفات في رسائل الأخطاء. */
  extension: string;
  blocks: OutputBlock[];
  isRunning: boolean;
  stdinOpen: boolean;
  /** الإدخال الجاهز للملف الحالي (يُكتب كله إلى البرنامج عند بدء التشغيل). */
  presetInput: string;
  presetDirty: boolean;
  hasFile: boolean;
  onPresetChange: (text: string) => void;
  onPresetSave: () => void;
  onSendLine: (line: string) => void;
  onCloseStdin: () => void;
  onClear: () => void;
  onJump: Jump;
}

export const Terminal: React.FC<TerminalProps> = ({
  extension, blocks, isRunning, stdinOpen, presetInput, presetDirty, hasFile,
  onPresetChange, onPresetSave, onSendLine, onCloseStdin, onClear, onJump,
}) => {
  // مرجع ثابت للدالة كي لا يُعاد رسم الكتل القديمة مع كل تحديث
  const jumpRef = useRef(onJump);
  jumpRef.current = onJump;
  const stableJump = useRef<Jump>((file, line, column) => jumpRef.current(file, line, column)).current;

  const bodyRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [line, setLine] = useState("");
  const [presetOpen, setPresetOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // نتابع آخر المخرجات ما لم يصعد المستخدم لقراءة ما سبق
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [blocks]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  };

  const send = () => {
    onSendLine(line);
    setLine("");
  };

  const copyAll = async () => {
    const text = blocks.map((b) => b.segs.map((seg) => seg.text).join("")).join("");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // الحافظة غير متاحة للواجهة: نسخ عبر عنصر نصي مؤقت
      const area = document.createElement("textarea");
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const canType = isRunning && stdinOpen;

  return (
    <div className="terminal-panel">
      <div className="terminal-header">
        <span>🖥️ مخرجات التشغيل</span>
        <span className="header-spacer" />
        <button className="terminal-tool" onClick={() => setPresetOpen((v) => !v)} data-testid="preset-toggle">
          {presetOpen ? "▾" : "◂"} إدخال جاهز{presetInput ? " ●" : ""}
        </button>
        <button
          className="terminal-tool" onClick={copyAll} disabled={blocks.length === 0}
          title="نسخ كل المخرجات إلى الحافظة" data-testid="copy-output"
        >
          {copied ? "✓ نُسخ" : "📋 نسخ"}
        </button>
        <button className="terminal-tool" onClick={onClear} disabled={isRunning}>مسح</button>
      </div>

      {presetOpen && (
        <div className="preset-panel">
          <div className="preset-hint">
            يُكتب هذا النص كله إلى البرنامج عند بدء التشغيل (مثل: ‎&lt; ملف.in‎)، ويبقى الإدخال اليدوي متاحاً بعده.
          </div>
          <textarea
            className="preset-text"
            dir="auto"
            value={presetInput}
            disabled={!hasFile}
            onChange={(e) => onPresetChange(e.target.value)}
            placeholder="سطر لكل استدعاء اقرأ()"
            data-testid="preset-text"
          />
          <button className="terminal-tool" onClick={onPresetSave} disabled={!hasFile || !presetDirty} data-testid="preset-save">
            حفظ كملف .in
          </button>
        </div>
      )}

      <div className="terminal-body" ref={bodyRef} onScroll={onScroll} data-testid="terminal-body">
        {blocks.length === 0
          ? "اضغط على ▶ تشغيل لعرض النتيجة..."
          : blocks.map((b) => <Block key={b.id} block={b} onJump={stableJump} extension={extension} />)}
      </div>

      <div className="stdin-row">
        <input
          className="stdin-input"
          dir="auto"
          value={line}
          disabled={!canType}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              send();
            }
          }}
          placeholder={
            !isRunning ? "الإدخال متاح أثناء تشغيل البرنامج"
              : stdinOpen ? "اكتب إدخالاً للبرنامج ثم Enter"
              : "أُغلق الإدخال (نهاية الإدخال)"
          }
          data-testid="stdin-input"
        />
        <button className="terminal-tool" onClick={send} disabled={!canType} data-testid="stdin-send">إرسال</button>
        <button
          className="terminal-tool"
          onClick={onCloseStdin}
          disabled={!canType}
          title="يرى البرنامج نهاية الإدخال: اقرأ() ترجع نصاً فارغاً بعدها"
          data-testid="stdin-close"
        >
          إنهاء الإدخال
        </button>
      </div>
    </div>
  );
};
