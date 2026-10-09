// تجربة العرض اليميني للصدفة: الحالات السبع في كل وضع، بلقطة لكل حالة. يُشغَّل بـ tests/e2e/run.sh --rtl
import { invoke } from "@tauri-apps/api/core";
import { clear, q, screenText, send, showTerminal, shot, sleep, waitFor } from "./terminal";

const report = (line: string) => invoke("e2e_report", { line });
const LEFT = "\x1b[D";
const KILL = "\x05\x15";
const MODES = ["ltr", "rtl-align", "rtl-flow", "rtl-anchor"] as const;

async function setMode(mode: string) {
  const select = q("term-shell-mode") as HTMLSelectElement;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, mode);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await sleep(300);
}

export async function rtlSpike() {
  try {
    await showTerminal();
    // مجلد قصير الاسم، كي يُرى سطر باروت كاملاً
    await send("cd /tmp && mkdir -p ميم && cd ميم && cp \"$OLDPWD\"/مختلط.م . 2>/dev/null; cp " + JSON.stringify(import.meta.env.VITE_E2E_PROJECT + "/مختلط.م") + " .\r");
    await sleep(600);
    for (const mode of MODES) {
      await setMode(mode);
      await clear();
      await sleep(400);
      await shot(`${mode}-1-prompt`);
      await send("echo hello world; ls -la /usr");
      await shot(`${mode}-2a-english-typing`);
      await send(LEFT.repeat(5));
      await shot(`${mode}-2b-english-midline`);
      await send(KILL + "ls -d /usr/*\r");
      await sleep(500);
      await shot(`${mode}-2c-english-output`);
      await clear();
      await send("echo مرحبا بالعالم");
      await shot(`${mode}-3-arabic-typing`);
      await send(KILL + "echo abc مرحبا بكم def 123");
      await shot(`${mode}-4-mixed-typing`);
      await send(LEFT.repeat(8));
      await shot(`${mode}-7a-after-arabic`);
      await send(LEFT.repeat(2));
      await shot(`${mode}-7b-inside-arabic`);
      await send("س");
      await shot(`${mode}-7c-inserted`);
      await send(KILL + "meem مختلط.م\r");
      await waitFor("ناتج ميم", () => /print/.test(screenText()), 20000);
      await shot(`${mode}-5-meem-output`);
      await clear();
      await send("printf 'كلمة عربية طويلة word %.0s' {1..9}; echo; printf 'abcdefghij%.0s' {1..17}; echo\r");
      await sleep(800);
      await shot(`${mode}-6-wrapped`);
      // الشاشة البديلة تبقى يسارية
      await send("htop\r");
      await sleep(1800);
      await shot(`${mode}-8-htop`);
      await send("q");
      await sleep(500);
      await report(`PASS ${mode}`);
    }
  } catch (err) {
    await report(`FAIL تجربة العرض اليميني — ${(err as Error).message}`);
  }
  await report("DONE-NOMEEM");
}
