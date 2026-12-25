import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { stageRoot } from './Dialog';

/** A tip that only repeats the words on screen is worth showing when those words are cut short. */
const says = (el: HTMLElement): string => {
  const tip = el.dataset.tip ?? '';
  return tip === el.textContent?.trim() && el.scrollWidth <= el.clientWidth ? '' : tip;
};

/** The one tooltip: mounted once, it shows the `data-tip` of whatever the mouse rests on, the keyboard reaches, or a
 *  finger taps when the tap does nothing else. */
export const Tip = () => {
  const [on, setOn] = useState<HTMLElement | null>(null);
  const [style, setStyle] = useState<React.CSSProperties>({});
  const bubble = useRef<HTMLDivElement>(null);
  const [, reread] = useReducer((n: number) => n + 1, 0);
  const text = on ? says(on) : '';

  useEffect(() => {
    const find = (e: Event): HTMLElement | null => (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-tip]') : null);
    const over = (e: PointerEvent) => { if (e.pointerType !== 'touch') setOn(find(e)); };
    const focus = (e: FocusEvent) => { const el = find(e); if (el?.matches(':focus-visible')) setOn(el); };
    const press = (e: PointerEvent) => { const el = find(e); setOn(e.pointerType === 'touch' && !el?.closest('button, a, select, input') ? el : null); };
    const off = () => setOn(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOn(null); };
    document.addEventListener('pointerover', over);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', off);
    document.addEventListener('pointerdown', press);
    document.addEventListener('scroll', off, true);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerover', over);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', off);
      document.removeEventListener('pointerdown', press);
      document.removeEventListener('scroll', off, true);
      document.removeEventListener('keydown', key);
    };
  }, []);

  // The control under the tip may change its words while it shows.
  useEffect(() => {
    if (!on) return undefined;
    const watch = new MutationObserver(reread);
    watch.observe(on, { attributes: true, attributeFilter: ['data-tip'] });
    return () => watch.disconnect();
  }, [on]);

  useLayoutEffect(() => {
    if (!on || !bubble.current) return undefined;
    const at = on.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = bubble.current;
    const center = Math.max(8, Math.min(at.left + (at.width - w) / 2, window.innerWidth - w - 8));
    const middle = at.top + (at.height - h) / 2;
    // Below, above, left, right, where the window has room: the first that covers nothing, else the one that covers least.
    const places = [[center, at.bottom + 8], [center, at.top - h - 8], [at.left - w - 8, middle], [at.right + 8, middle]]
      .filter(([x, y]) => x >= 4 && y >= 4 && x + w <= innerWidth - 4 && y + h <= innerHeight - 4);
    const avoid = 'button,a,input,select,textarea,summary,figure,img,video,.stat__value,.brow,.bar,.badge,.orb-globe,.t-value,.room-name';
    const boxes = [...document.querySelectorAll(avoid)]
      .filter(el => !on.contains(el) && !el.contains(on) && !el.closest('[hidden],[inert],[aria-hidden="true"]'))
      .map(el => el.getBoundingClientRect());
    const covered = places.map(([x, y]) => boxes.reduce((sum, b) => sum +
      Math.max(0, Math.min(b.right, x + w) - Math.max(b.left, x)) * Math.max(0, Math.min(b.bottom, y + h) - Math.max(b.top, y)), 0));
    const [left, top] = places[covered.indexOf(Math.min(...covered))] ?? [center, 4];
    setStyle({ left, top });
    on.setAttribute('aria-describedby', 'tip');
    return () => on.removeAttribute('aria-describedby');
  }, [on, text]);

  if (!text || !on?.isConnected) return null;
  return createPortal(<div ref={bubble} id="tip" role="tooltip" className="tip" style={style}>{text}</div>, stageRoot());
};
