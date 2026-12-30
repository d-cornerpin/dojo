import type RFB from '@novnc/novnc/core/rfb.js';

/** Over the picture the pointer is always the system's arrow: the library draws none of its own, so there is never a second one. */
export function showArrow(rfb: RFB): void {
  rfb._cursor.change = () => { /* the arrow stays */ };
  rfb._canvas.style.cursor = 'default';
}

/** Lets go on the Mac of every key and mouse button held in the view. The library sends nothing once it only watches, so this comes first. */
export function letGo(rfb: RFB): void {
  rfb._keyboard._allKeysUp();
  if (rfb._mouseButtonMask) rfb._handleMouseButton(rfb._mousePos.x, rfb._mousePos.y, false, rfb._mouseButtonMask);
}
