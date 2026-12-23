// MODALSHELL: the one frame every pop-up window hangs from. It gives backdrop > panel, a
// modal dialog role, the same close button at the top right, Escape closing the topmost window
// only, focus entering on open and returning to the opener on close, Tab kept inside, and a place on
// the stage, so it opens inside the screen wherever it is opened from. The LOOK stays a call-site matter:
// class names pass through, and a backdrop click closes only when target !== currentTarget.

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useEscape } from '../lib/escape';

/** What `Tab` may visit inside a panel: the standard focusable set. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Where a window or a floating note is drawn: the stage, or the page when there is no stage. */
export const stageRoot = (): Element => document.querySelector('.dojo3-stage') ?? document.body;

export const ModalShell = ({
  onClose,
  children,
  className,
  backdropClassName,
  panelClassName,
  closeOnEscape = true,
  closeOnBackdrop = true,
  label,
}: {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  backdropClassName?: string;
  panelClassName?: string;
  closeOnEscape?: boolean;
  closeOnBackdrop?: boolean;
  label?: string;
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
    const first = all.find((el) => !el.classList.contains('modal-close')) ?? all[0] ?? panel;
    first.focus();
    // A first field that cannot take focus (e.g. a display:none file input)
    // would leave the window with nothing focused at all; the panel can.
    if (document.activeElement !== first) panel.focus();
    return () => {
      opener?.focus();
    };
  }, []);

  // Always a layer of the one Escape: a window that may not close now still keeps Escape from what is behind it.
  useEscape(true, () => { if (closeOnEscape) onClose(); });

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
  // columns would carry the window off the screen. The stage keeps the theme's window styles.
  return createPortal(
    <div
      className={[className, backdropClassName].filter(Boolean).join(' ')}
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={panelClassName}
        onKeyDown={onPanelKeyDown}
      >
        <button type="button" className="modal-close" onClick={onClose} disabled={!closeOnEscape} aria-label="Close">×</button>
        {children}
      </div>
    </div>,
    stageRoot(),
  );
};
