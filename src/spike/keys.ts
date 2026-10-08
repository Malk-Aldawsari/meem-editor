// تجربة الطرفية: تحويل ضغطات المفاتيح الخاصة إلى البايتات التي تنتظرها برامج الطرفية (xterm).
// الأحرف المطبوعة لا تمر من هنا: تأتي نصاً من حقل الإدخال (فتعمل لوحة المفاتيح العربية كما هي).

const CSI: Record<string, string> = {
  ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", Home: "H", End: "F",
};
const TILDE: Record<string, number> = {
  Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24,
};
const SS3: Record<string, string> = { F1: "P", F2: "Q", F3: "R", F4: "S" };

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** البايتات لمفتاح خاص، أو null إن كان حرفاً مطبوعاً يأتي من حقل الإدخال. */
export function keyToBytes(e: KeyLike, applicationCursor: boolean): string | null {
  const esc = "\x1b";
  const modifier = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0);
  if (e.key in CSI) {
    if (modifier > 1) return `${esc}[1;${modifier}${CSI[e.key]}`;
    return (applicationCursor ? `${esc}O` : `${esc}[`) + CSI[e.key];
  }
  if (e.key in TILDE) return modifier > 1 ? `${esc}[${TILDE[e.key]};${modifier}~` : `${esc}[${TILDE[e.key]}~`;
  if (e.key in SS3) return `${esc}O${SS3[e.key]}`;
  switch (e.key) {
    case "Enter": return e.altKey ? `${esc}\r` : "\r";
    case "Backspace": return e.altKey ? `${esc}\x7f` : e.ctrlKey ? "\x08" : "\x7f";
    case "Tab": return e.shiftKey ? `${esc}[Z` : "\t";
    case "Escape": return esc;
  }
  // Ctrl+حرف: الموضع الفيزيائي للمفتاح (code) كي يعمل Ctrl+C والتخطيط عربي
  if (e.ctrlKey && !e.altKey && !e.metaKey) {
    const letter = /^Key([A-Z])$/.exec(e.code ?? "")?.[1] ?? (/^[a-zA-Z]$/.test(e.key) ? e.key.toUpperCase() : null);
    if (letter) return String.fromCharCode(letter.charCodeAt(0) - 64);
    const other: Record<string, string> = { " ": "\x00", "[": esc, "\\": "\x1c", "]": "\x1d", "/": "\x1f" };
    if (e.key in other) return other[e.key];
  }
  if (e.altKey && !e.ctrlKey && e.key.length === 1) return esc + e.key;
  return null;
}
