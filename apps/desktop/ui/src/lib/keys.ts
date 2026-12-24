/** True while an input method (Japanese, Chinese, …) owns the keystroke. WebKit
 *  reports the committing Enter after composition ended, as keyCode 229. */
export function isComposing(e: { isComposing: boolean; keyCode: number }): boolean {
  return e.isComposing || e.keyCode === 229;
}
