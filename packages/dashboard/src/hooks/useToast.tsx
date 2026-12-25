import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';

// The toast queue. The card stack times each card while it is on screen; only an action toast (`addActionToast`,
// needsAction) stays until acted on. `success` is an alias of `info`.

export type ToastLevel = 'info' | 'success' | 'warning' | 'error';

/** Options for an owner card: one card per dedupeKey. */
export interface ActionToastOptions {
  message: string;
  dedupeKey: string;
  /** Card tone; defaults to 'warning' (amber, matching the Vitals pending tone). */
  level?: ToastLevel;
  /** Called when the person presses the card's X (an owner card tells the server). */
  onDismiss?: () => void;
  /** Where a press on the card leads; without it the press unfolds the text. */
  onOpen?: () => void;
  /** Does the person have to act? Default true: sticky, holds the orb's red alert until acted on.
   *  False: an informational card, leaves on its level's timer, never reddens the orb. */
  needsAction?: boolean;
}


export interface Toast {
  id: number;
  message: string;
  level: ToastLevel;
  timestamp: number;
  // Owner-card fields, all optional: plain toasts keep their shape and auto-dismiss.
  /** Never auto-dismiss; stays until acted on or removed by key. */
  sticky?: boolean;
  /** Hold the orb's red alert tint while this toast is on screen; the orb surface reads it. */
  alertOrb?: boolean;
  /** Stable external id (e.g. healer:<id>): re-emit updates in place, a resolved frame removes by key. */
  dedupeKey?: string;
  /** Called when the person presses the X, not when a timer, a sweep or a key removes it. */
  onDismiss?: () => void;
  onOpen?: () => void;
  /** Its card is fading; the same words sent now are a new notice. */
  closing?: boolean;
}

interface ToastContextValue {
  toasts: Toast[];
  addToast: (message: string, level: ToastLevel) => void;
  /** Post an owner card. Dedupes on dedupeKey: a re-emit for the same key refreshes the card in place. */
  addActionToast: (opts: ActionToastOptions) => void;
  /** Let the card fade; it removes itself after that. */
  closeToast: (id: number) => void;
  removeToast: (id: number) => void;
  /** Remove whatever toast currently carries this dedupeKey (no-op if none). */
  removeToastByKey: (dedupeKey: string) => void;
  info: (message: string) => void;
  success: (message: string) => void;
  warning: (message: string) => void;
  error: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let toastIdCounter = 0;

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const closeToast = useCallback((id: number) => {
    setToasts(prev => prev.map(t => (t.id === id ? { ...t, closing: true } : t)));
  }, []);

  const removeToast = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const removeToastByKey = useCallback((dedupeKey: string) => {
    setToasts(prev => prev.filter(t => t.dedupeKey !== dedupeKey));
  }, []);

  // An owner card: deduped on dedupeKey so a re-emit refreshes
  // the same card in place (same id + slot: no orb re-startle, no jump). Only a card the person
  // must act on (`needsAction`) stays sticky and red; an informational one leaves on its timer.
  const addActionToast = useCallback((opts: ActionToastOptions) => {
    const needsAction = opts.needsAction ?? true;
    const level = opts.level ?? ('warning' as ToastLevel);
    const fresh = ++toastIdCounter;
    setToasts(prev => {
      const fields = {
        message: opts.message,
        level,
        sticky: needsAction,
        alertOrb: needsAction,
        dedupeKey: opts.dedupeKey,
        onDismiss: opts.onDismiss,
        onOpen: opts.onOpen,
      };
      const idx = prev.findIndex(t => !t.closing && t.dedupeKey === opts.dedupeKey);
      if (idx >= 0) {
        const next = [...prev];
        // A card that leaves by itself takes the fresh id, so its time runs from this showing.
        next[idx] = { ...next[idx], ...fields, ...(needsAction ? {} : { id: fresh }) };
        return next;
      }
      return [...prev, { id: fresh, timestamp: Date.now(), ...fields }];
    });
  }, []);

  const addToast = useCallback((message: string, level: ToastLevel) => {
    const id = ++toastIdCounter;
    setToasts(prev => {
      // Dedupe by message + level, and against a sticky card carrying the same words: an owner
      // card supersedes an agent's own copy, one card per incident.
      if (prev.some(t => !t.closing && t.message === message && (t.level === level || t.sticky))) return prev;
      return [...prev, { id, message, level, timestamp: Date.now() }];
    });
  }, []);

  const value: ToastContextValue = {
    toasts,
    addToast,
    addActionToast,
    closeToast,
    removeToast,
    removeToastByKey,
    info: useCallback((msg: string) => addToast(msg, 'info'), [addToast]),
    success: useCallback((msg: string) => addToast(msg, 'success'), [addToast]),
    warning: useCallback((msg: string) => addToast(msg, 'warning'), [addToast]),
    error: useCallback((msg: string) => addToast(msg, 'error'), [addToast]),
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextValue => {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within <ToastProvider>');
  return ctx;
};
