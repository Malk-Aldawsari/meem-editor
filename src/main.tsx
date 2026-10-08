import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
if (import.meta.env.VITE_TERMINAL_SPIKE === "1") {
  // تجربة الطرفية (src/spike): صفحة مستقلة بدل المحرر، لا تُحمَّل إلا بهذا المتغير. بلا StrictMode
  // كي لا يُفتح الـ PTY مرتين في وضع التطوير.
  void import("./spike/SpikePage").then(({ default: SpikePage }) => {
    root.render(<SpikePage />);
    if (import.meta.env.VITE_SPIKE_AUTO === "1") void import("./spike/driver").then((m) => m.runSpike());
  });
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

// اختبار التشغيل الآلي (src/e2e) — وضع التطوير فقط ومع VITE_E2E=1؛ لا يدخل نسخة الإنتاج
if (import.meta.env.DEV && import.meta.env.VITE_E2E === "1" && import.meta.env.VITE_TERMINAL_SPIKE !== "1") {
  import("./e2e/scenario").then((m) => m.runScenario());
}
