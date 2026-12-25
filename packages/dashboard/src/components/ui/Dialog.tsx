import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../../lib/escape';
import { Button } from './Button';
import { Icon } from './Icon';
import { Question } from './Question';

/** What `Tab` may visit inside a panel: the standard focusable set. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where a window or a floating note is drawn: the stage, or the page when there is no stage. */
export const stageRoot = (): Element => document.querySelector('.dojo3-stage') ?? document.body;

/** The one window that lies over the page: a title, the same close at its top right, Escape closing the topmost only,
 *  focus going in on open and back to the opener on close, Tab kept inside. Once something was typed or picked in it,
 *  Escape, the close button and the backdrop ask first; `unsaved` is for a window that stays open after it saves. */
export const Dialog = ({ title, size, locked = false, unsaved, onClose, children }: {
  title: string; size?: 'wide' | 'full'; locked?: boolean; unsaved?: boolean; onClose: () => void; children: ReactNode;
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  // Read while rendering: a field with `autoFocus` has the focus before any effect runs.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const typed = useRef<HTMLElement | null>(null);
  const [asking, setAsking] = useState(false);

  const close = () => {
    if (locked) return;
    if (unsaved ?? typed.current) setAsking(true); else onClose();
  };
  const noteTyping = (e: FormEvent<HTMLDivElement>) => {
    const field = e.target as HTMLInputElement;
    if (field.type !== 'search') typed.current = field;
  };
  const keep = () => {
    setAsking(false);
    // A field that is gone or cannot be focused ignores the call and the window keeps the focus.
    panelRef.current?.focus();
    typed.current?.focus();
  };

  // Enter on open, return to the opener on close. Runs once for the window's life:
  // re-running mid-save would yank the caret out of a field the owner is typing in.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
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
  }, [opener]);

  // Always a layer of the one Escape: a window that may not close now still keeps Escape from what is behind it.
  useEscape(true, close);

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
    <div className="dialog" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`dialog__panel ${size ? `dialog__panel--${size}` : ''}`}
        onKeyDown={onPanelKeyDown}
        onChange={noteTyping}
      >
        <div className="dialog__head">
          <h2 className="t-page">{title}</h2>
          <Button kind="icon" tip="Close" onClick={close} disabled={locked}><Icon name="x" /></Button>
        </div>
        {children}
        {asking && !locked && <Question ask="Throw away what you typed?" yes="Throw away" onYes={onClose} onCancel={keep} />}
      </div>
    </div>,
    stageRoot(),
  );
};
