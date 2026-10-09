import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// اختبار التشغيل الآلي (src/e2e) — وضع التطوير فقط ومع VITE_E2E=1؛ لا يدخل نسخة الإنتاج
if (import.meta.env.DEV && import.meta.env.VITE_E2E === "1") {
  import("./e2e/scenario").then((m) => m.runScenario());
}
