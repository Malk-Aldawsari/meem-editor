// حجم لوحة الطرفية: الافتراضي والحدود.

/** ارتفاع اللوحة الافتراضي، وحدّها الأدنى، وأقل ما يبقى للمحرر فوقها (بالبكسل). */
export const TERMINAL_HEIGHT = 300;
export const TERMINAL_MIN = 110;
export const EDITOR_MIN = 140;

/** الارتفاع المطلوب محصوراً بين الحدّ الأدنى للوحة وما يُبقي للمحرر حدّه الأدنى من المساحة المتاحة. */
export function clampTerminalHeight(wanted: number, available: number): number {
  return Math.round(Math.max(TERMINAL_MIN, Math.min(wanted, Math.max(TERMINAL_MIN, available - EDITOR_MIN))));
}
