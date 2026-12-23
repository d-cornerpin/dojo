import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../../lib/escape';
import { Button } from './Button';
import { Icon } from './Icon';

/** What `Tab` may visit inside a panel: the standard focusable set. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where a window or a floating note is drawn: the stage, or the page when there is no stage. */
export const stageRoot = (): Element => document.querySelector('.dojo3-stage') ?? document.body;

/** The one window that lies over the page: a title, the same close at its top right, Escape closing the topmost only,
 *  focus going in on open and back to the opener on close, Tab kept inside. */
export const Dialog = ({ title, size, locked = false, closeOnBackdrop = true, onClose, children }: {
  title: string; size?: 'wide' | 'full'; locked?: boolean; closeOnBackdrop?: boolean; onClose: () => void; children: ReactNode;
}) => {
  const panelRef = useRef<HTMLDivElement>(null);

  // Enter on open, return to the opener on close. Runs once for the window's life:
  // re-running mid-save would yank the caret out of a field the owner is typing in.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const opener = document.activeElement as HTMLElement | null;
    // The close button comes first in the panel; the caret belongs in the window's own first control.
    const all = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = all.find((el) => !el.closest('.dialog__head')) ?? all[0] ?? panel;
    first.focus();
    // A first field that cannot take focus (e.g. a display:none file input)
    // would leave the window with nothing focused at all; the panel can.
    if (document.activeElement !== first) panel.focus();
    return () => {
      opener?.focus();
    };
  }, []);

  // Always a layer of the one Escape: a window that may not close now still keeps Escape from what is behind it.
  useEscape(true, () => { if (!locked) onClose(); });

  // Keep Tab inside the panel. The page behind a modal is unreachable, so the
  // focus ring must not walk out of it from either end.
  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const items = panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE);
    if (!items || items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Drawn on the stage itself, never inside the thing that opened it: a parent that moves, clips or lays out in
  // columns would carry the window off the screen.
  return createPortal(
    <div className="dialog" onClick={(e) => { if (closeOnBackdrop && !locked && e.target === e.currentTarget) onClose(); }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`dialog__panel ${size ? `dialog__panel--${size}` : ''}`}
        onKeyDown={onPanelKeyDown}
      >
        <div className="dialog__head">
          <h2 className="t-page">{title}</h2>
          <Button kind="icon" tip="Close" onClick={onClose} disabled={locked}><Icon name="x" /></Button>
        </div>
        {children}
      </div>
    </div>,
    stageRoot(),
  );
};
