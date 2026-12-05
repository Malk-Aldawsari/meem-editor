// التقاط أخطاء الواجهة: معالج عام (window.onerror و unhandledrejection) وحدّ أخطاء React، يكتبان في سجل المحرر
// نفسه (crashlog.rs) بلا محتوى ملفات المستخدم. لا شبكة ولا إرسال.
import React from "react";
import { invoke } from "@tauri-apps/api/core";

let logging = false;

/** يكتب خطأ الواجهة في السجل (ولا يعيد المحاولة إن فشلت الكتابة نفسها). */
export function logFrontendError(message: string, source?: string, stack?: string) {
  if (logging) return;
  logging = true;
  invoke("log_frontend_error", { message: message.slice(0, 2000), source: source ?? null, stack: stack?.slice(0, 4000) ?? null })
    .catch(() => undefined)
    .finally(() => { logging = false; });
}

export function installErrorHandlers() {
  window.addEventListener("error", (e) => {
    const where = e.filename ? `${e.filename.replace(/^.*\//, "")}:${e.lineno}:${e.colno}` : undefined;
    logFrontendError(String(e.message || e.error || "error"), where, e.error instanceof Error ? e.error.stack : undefined);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason;
    logFrontendError(`unhandled promise rejection: ${reason instanceof Error ? reason.message : String(reason)}`, undefined,
      reason instanceof Error ? reason.stack : undefined);
  });
}

/** حدّ أخطاء React: خطأ في رسم الواجهة لا يترك نافذة فارغة، بل رسالة وزر إعادة تحميل، ويُكتب في السجل. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };

  static getDerivedStateFromError(error: unknown) {
    return { failed: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    logFrontendError(`interface rendering error: ${error instanceof Error ? error.message : String(error)}`, undefined,
      `${error instanceof Error ? error.stack ?? "" : ""}\n${info.componentStack ?? ""}`);
  }

  render() {
    if (this.state.failed === null) return this.props.children;
    return (
      <div className="crash-screen" data-testid="crash-screen">
        <h2>An error occurred in the editor interface</h2>
        <p>The error was written to the editor's log. Reload the interface; the files saved on disk are not affected.</p>
        <button className="btn btn-primary" onClick={() => window.location.reload()}>Reload the interface</button>
      </div>
    );
  }
}
