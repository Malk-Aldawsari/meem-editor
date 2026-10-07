import React, { useEffect } from "react";

export interface ModalAction {
  label: string;
  onClick: () => void;
  kind?: "primary" | "danger" | "plain";
  disabled?: boolean;
  testId?: string;
}

interface ModalProps {
  title: string;
  children: React.ReactNode;
  actions: ModalAction[];
  /** يُستدعى عند Escape (مطابق لزر الإلغاء). */
  onCancel: () => void;
  testId?: string;
}

export const Modal: React.FC<ModalProps> = ({ title, children, actions, onCancel, testId }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" data-testid={testId}>
        <h3 className="modal-title">{title}</h3>
        <div className="modal-body">{children}</div>
        <div className="modal-actions">
          {actions.map((a) => (
            <button
              key={a.label}
              className={`btn ${a.kind === "primary" ? "btn-run" : a.kind === "danger" ? "btn-stop" : "btn-quiet"}`}
              onClick={a.onClick}
              disabled={a.disabled}
              data-testid={a.testId}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
