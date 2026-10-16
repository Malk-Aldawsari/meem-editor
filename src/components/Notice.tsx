import React, { useState } from "react";

interface NoticeProps {
  text: string;
  /** صنف CSS إضافي (notice-info, notice-setup). */
  kind?: string;
  testId: string;
  /** مفتوحة عند ظهورها (رسالة فيها خطوات يجب أن تُقرأ)؛ وإلا سطر واحد مقتطع. */
  startOpen?: boolean;
  onClose?: () => void;
  children?: React.ReactNode;
}

/**
 * شريط رسالة لا يدفع التخطيط: الرسالة الطويلة سطر واحد مقتطع بـ «…» والنص الكامل عند النقر (بحدّ أقصى للارتفاع
 * وتمرير داخلي) أو في التلميح.
 */
export const Notice: React.FC<NoticeProps> = ({ text, kind = "", testId, startOpen = false, onClose, children }) => {
  const long = text.includes("\n") || text.length > 140;
  const [open, setOpen] = useState(startOpen);
  return (
    <div className={`notice ${kind} ${long && open ? "notice-open" : "notice-clamped"}`} data-testid={testId}>
      <span className="notice-text" title={long && !open ? text : undefined} onClick={() => long && setOpen((v) => !v)}>{text}</span>
      {long && (
        <button className="btn btn-quiet notice-more" onClick={() => setOpen((v) => !v)} data-testid={`${testId}-more`}>
          {open ? "أقل" : "المزيد"}
        </button>
      )}
      {children}
      {onClose && <button className="terminal-close" onClick={onClose}>✕</button>}
    </div>
  );
};
