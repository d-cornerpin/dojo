import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../../lib/escape';
import { Button } from './Button';
import { Icon } from './Icon';
import { stageRoot } from './Dialog';

/** The one list that lies on top of the page: a menu, or a pulldown's choices. It opens under what called it (above,
 *  when there is no room below), arrows walk through it, Enter in its search field takes the first match, and Escape, a tap beside it,
 *  a scroll of the page or a new window size closes it. */
export const Popup = ({ anchor, role, label, pending, titled, onClose, children }: {
  anchor: HTMLElement; role: 'menu' | 'listbox'; label?: string; pending?: boolean; titled?: boolean; onClose: () => void; children: ReactNode;
}) => {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEscape(true, onClose);

  // Placed first, then focused, so that a chosen entry far down the list is scrolled into view.
  useLayoutEffect(() => {
    const at = anchor.getBoundingClientRect();
    const { style } = box.current!;
    style.top = style.bottom = style.maxHeight = style.left = '';
    const { offsetWidth, offsetHeight } = box.current!;
    const below = window.innerHeight - at.bottom - 12;
    const above = at.top - 12;
    const up = offsetHeight > below && above > below;
    style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - Math.max(offsetWidth, at.width) - 8))}px`;
    style.minWidth = `${at.width}px`;
    style.maxHeight = `${up ? above : below}px`;
    if (up) style.bottom = `${window.innerHeight - at.top + 4}px`; else style.top = `${at.bottom + 4}px`;
    (box.current!.querySelector<HTMLElement>('input, [aria-selected="true"], [aria-checked="true"]') ?? box.current!.querySelector('button'))?.focus();
  }, [anchor, pending]);

  useEffect(() => {
    const away = (e: Event): void => {
      // A streaming conversation can scroll independently of the control that opened this list.
      if (e.type === 'scroll' && e.target instanceof Node && !e.target.contains(anchor)) return;
      if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close.current();
    };
    const resized = (): void => close.current();
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('scroll', away, true);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('scroll', away, true);
      window.removeEventListener('resize', resized);
      if (!document.activeElement || document.activeElement === document.body) anchor.focus();
    };
  }, [anchor]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') { e.preventDefault(); onClose(); anchor.focus(); return; }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); box.current!.querySelector<HTMLElement>('button:not(:disabled)')?.click(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...box.current!.querySelectorAll<HTMLElement>('input, button:not(:disabled)')];
    all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]?.focus();
  };

  return createPortal(
    <div ref={box} className={titled ? 'popup popup--titled' : 'popup'} role={role} aria-label={label} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
      {titled && (
        <div className="popup__head t-title">
          {label}
          <Button kind="icon" tip="Close" onClick={onClose}><Icon name="x" /></Button>
        </div>
      )}
      {children}
    </div>,
    stageRoot(),
  );
};
