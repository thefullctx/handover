import type { MouseEvent } from "react";

/** False for the move WebKit reports when a list appears, or scrolls, under a
 *  resting pointer: that must not change what Enter acts on. */
export function pointerMoved(e: MouseEvent): boolean {
  return e.nativeEvent.movementX !== 0 || e.nativeEvent.movementY !== 0;
}
