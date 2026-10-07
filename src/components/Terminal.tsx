import React, { useEffect, useRef, useState } from "react";
import { Segment } from "../types";

interface TerminalProps {
  segments: Segment[];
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
}

export const Terminal: React.FC<TerminalProps> = ({
  segments, isRunning, stdinOpen, presetInput, presetDirty, hasFile,
  onPresetChange, onPresetSave, onSendLine, onCloseStdin, onClear,
}) => {
  const bodyRef = useRef<HTMLPreElement>(null);
  const stickToBottom = useRef(true);
  const [line, setLine] = useState("");
  const [presetOpen, setPresetOpen] = useState(false);

  // نتابع آخر المخرجات ما لم يصعد المستخدم لقراءة ما سبق
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [segments]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  };

  const send = () => {
    onSendLine(line);
    setLine("");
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

      <pre className="terminal-body" ref={bodyRef} onScroll={onScroll} data-testid="terminal-body">
        {segments.length === 0
          ? "اضغط على ▶ تشغيل لعرض النتيجة..."
          : segments.map((s, i) => (
              <span key={i} className={`seg seg-${s.kind}`}>{s.text}</span>
            ))}
      </pre>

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
