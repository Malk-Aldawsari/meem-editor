// سجل تصحيح إدخال الطرفية (اختياري، بالمتغير MEEM_DEBUG_INPUT): كل حدث لوحة مفاتيح أو إدخال أو تركيب أو لصق
// يصل عارض الطرفية يُبلَّغ للخلفية، التي تحفظ آخر 100 حدث في ملف مع كل ما كُتب إلى الـ PTY. بلا المتغير لا شيء.
import { invoke } from "@tauri-apps/api/core";

let enabled: boolean | null = null;
let file: string | null = null;
let queue: string[] = [];
let timer = 0;

/** يسأل الخلفية مرة: هل التسجيل مفعّل، وأين ملفه. */
export async function inputDebugFile(): Promise<string | null> {
  if (enabled === null) {
    file = await invoke<string | null>("debug_input_file").catch(() => null);
    enabled = file !== null;
  }
  return file;
}

export const inputDebugEnabled = () => enabled === true;

/** يضيف سطراً للسجل (يُرسل على دفعات). */
export function debugInput(line: string) {
  if (enabled !== true) return;
  queue.push(line);
  if (timer) return;
  timer = window.setTimeout(() => {
    timer = 0;
    const lines = queue;
    queue = [];
    void invoke("debug_input_events", { lines }).catch(() => undefined);
  }, 150);
}

const quote = (value: unknown) => JSON.stringify(value ?? null);

/** وصف حدث DOM في سطر: النوع، ثم ما يخصه من حقول. */
export function describeEvent(e: Event): string {
  const target = e.target instanceof HTMLElement ? (e.target.getAttribute("data-testid") ?? e.target.tagName.toLowerCase()) : "?";
  const parts = [`${e.type} trusted=${e.isTrusted} target=${target}`];
  if (e instanceof KeyboardEvent) {
    const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "meta"].filter(Boolean).join("+");
    parts.push(`key=${quote(e.key)} code=${e.code} keyCode=${e.keyCode} mods=${mods || "-"} repeat=${e.repeat} composing=${e.isComposing}`);
  } else if (e instanceof CompositionEvent) {
    parts.push(`data=${quote(e.data)}`);
  } else if (e instanceof InputEvent) {
    parts.push(`inputType=${e.inputType} data=${quote(e.data)} composing=${e.isComposing}`);
  } else if (e instanceof ClipboardEvent) {
    parts.push(`text=${quote(e.clipboardData?.getData("text") ?? "")}`);
  } else if (e instanceof MouseEvent) {
    parts.push(`button=${e.button}`);
  }
  if (e.target instanceof HTMLTextAreaElement) parts.push(`value=${quote(e.target.value)}`);
  return parts.join(" ");
}

export const DEBUG_EVENTS = [
  "keydown", "keyup", "beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "paste", "focusin", "focusout", "auxclick",
] as const;
