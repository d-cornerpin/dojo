import type RFB from '@novnc/novnc/core/rfb.js';
import { getKeysym } from '@novnc/novnc/core/input/util.js';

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

/** The clicks of the Mac's wheel for one step of ours, from a mouse wheel or two fingers: one click alone moves a page very little. */
const WHEEL_CLICKS = 30;

/** Sends every step of the wheel as that many clicks, and at most ten steps in a tenth of a second. */
export function turnWheel(rfb: RFB): void {
  const press = rfb._handleMouseButton.bind(rfb);
  let since = 0, steps = 0;
  rfb._handleMouseButton = (x: number, y: number, down: boolean, button: number) => {
    if (button < 0x8) { press(x, y, down, button); return; }   // from the fourth on, VNC's buttons are the wheel
    if (!down) return;
    if (Date.now() - since > 100) { since = Date.now(); steps = 0; }
    if (++steps > 10) return;
    for (let i = 0; i < WHEEL_CLICKS; i++) { press(x, y, true, button); press(x, y, false, button); }
  };
}

/** Holds a key down on the Mac until it is let go here or by `letGo`. macOS takes a viewer's Alt for its Command key. */
export function holdKey(rfb: RFB, key: 'Command' | 'Shift', down: boolean): void {
  rfb._keyboard._sendKeyEvent(getKeysym({ key: key === 'Command' ? 'Alt' : key }), key, down);
}

/** Presses one key: a character, or a key by its browser name. What a keyboard would need Shift for gets it. A Command that was held is let go after it. */
export function pressKey(rfb: RFB, key: string): void {
  if (/^[A-Z~!@#$%^&*()_+{}|:"<>?]$/.test(key)) holdKey(rfb, 'Shift', true);
  rfb.sendKey(getKeysym({ key }));
  rfb._keyboard._allKeysUp();
}

/** The library takes no movement of a finger for one below 50 pixels. It is told of fingers five times as far apart, so 10 are enough, for a step of the wheel too. */
const STRETCH = 5;
const within = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);

/** On a touch screen the picture is worked like a trackpad: a finger moves the pointer by as much as it moves itself, and
 *  taps, a held finger (a drag) and scrolling happen where the pointer is. The library still tells the gestures apart and
 *  does the clicking; only the place is changed. An enlarged picture follows the pointer; who only watches moves it with one
 *  finger or two. That and a pinch are for the view alone and never reach the Mac. Returns what brings the Mac's pointer to where the arrow is drawn. */
export function trackpad(rfb: RFB, arrow: HTMLElement, frame: HTMLElement, pinch: (start: boolean, by: number, x: number, y: number) => void): () => void {
  const picture: HTMLCanvasElement = rfb._canvas;
  const fingers = rfb._gestures;
  fingers.attach(rfb._screen);   // the black beside the picture too: there the thumbs are on a phone on its side
  for (const step of ['_touchStart', '_touchMove']) {
    const own = fingers[step];
    fingers[step] = (id: number, x: number, y: number) => own.call(fingers, id, x * STRETCH, y * STRETCH);
  }
  const at = { x: 0.5, y: 0.5 };   // the pointer's place, as a part of the picture
  let last: { x: number; y: number } | undefined, held = { x: 0, y: 0 }, spread = 1;
  const tip = () => {
    const box = picture.getBoundingClientRect();
    return { x: box.left + at.x * box.width, y: box.top + at.y * box.height };
  };
  const draw = () => {
    const { x, y } = tip(), box = arrow.parentElement!.getBoundingClientRect();
    Object.assign(arrow.style, { left: `${x - box.left}px`, top: `${y - box.top}px` });
  };
  new ResizeObserver(draw).observe(picture);
  /** Moves the pointer to a place of the page: as far as the middle of the Mac's last pixel, so that its edges can be reached. */
  const place = (x: number, y: number) => {
    const box = picture.getBoundingClientRect();
    at.x = within((x - box.left) / box.width, 0, 1 - 0.5 / picture.width);
    at.y = within((y - box.top) / box.height, 0, 1 - 0.5 / picture.height);
    draw();
  };
  const point = () => {
    const { x, y } = tip(), box = picture.getBoundingClientRect();
    rfb._handleMouseMove(x - box.left, y - box.top);
  };

  const gesture = (e: Event) => {
    const g = (e as CustomEvent).detail;
    if (!g?.type) return;
    const start = e.type === 'gesturestart', two = g.type === 'twodrag';
    const x = (two ? g.magnitudeX : g.clientX) / STRETCH, y = (two ? g.magnitudeY : g.clientY) / STRETCH;
    if (start) held = { x: frame.scrollLeft + x, y: frame.scrollTop + y };
    // The pointer starts with the first movement the library tells of: what the finger went before that is no jump.
    const from = (!start && last) || { x, y };
    last = start ? undefined : { x, y };
    const enlarged = picture.clientWidth > frame.clientWidth || picture.clientHeight > frame.clientHeight;
    if (g.type === 'pinch' || (enlarged && rfb.viewOnly && (two || g.type === 'drag'))) {
      if (g.type === 'pinch') {
        const wide = Math.hypot(g.magnitudeX, g.magnitudeY);
        if (start) spread = wide;
        pinch(start, wide / spread, x, y);
      } else frame.scrollTo(held.x - x, held.y - y);
      // The pointer stays in sight: a tap never lands where nobody looks.
      const seen = frame.getBoundingClientRect(), moved = tip();
      place(within(moved.x, seen.left, seen.right - arrow.offsetWidth), within(moved.y, seen.top, seen.bottom - arrow.offsetHeight));
      return;
    }
    if (g.type === 'drag' || g.type === 'longpress') {
      const now = tip();
      place(now.x + x - from.x, now.y + y - from.y);
      arrow.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (g.type === 'drag') { point(); return; }
    const { x: clientX, y: clientY } = tip();
    Object.assign(g, { clientX, clientY });
    if (g.type === 'longpress') g.type = 'drag';
    rfb._gestureLastTapTime = null;   // else a quick second tap would land where the first one was
    rfb._handleGesture(e);
  };
  for (const name of ['gesturestart', 'gesturemove', 'gestureend']) rfb._screen.addEventListener(name, gesture);
  return point;
}
