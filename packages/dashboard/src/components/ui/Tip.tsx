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
    const top = at.bottom + 8 + h > window.innerHeight ? at.top - h - 8 : at.bottom + 8;
    setStyle({ top, left: Math.max(8, Math.min(at.left + at.width / 2 - w / 2, window.innerWidth - w - 8)) });
    on.setAttribute('aria-describedby', 'tip');
    return () => on.removeAttribute('aria-describedby');
  }, [on, text]);

  if (!text || !on?.isConnected) return null;
  return createPortal(<div ref={bubble} id="tip" role="tooltip" className="tip" style={style}>{text}</div>, stageRoot());
};
