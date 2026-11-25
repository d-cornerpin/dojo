import { useEffect, useRef } from 'react';
import { useToast } from '../hooks/useToast';
import { useDojoOrb } from './orb/OrbProvider';

// The dojo3 notification surface: tiered glass cards under the orb that drive its reaction, fed by the
// shared toast queue (useToast). info/success: teal and a pulse; warning and a plain error: amber and a
// startle, gone by their timer; a card that needs the person to act (alertOrb) holds the orb red until acted on.

export function Dojo3Notifications() {
  const { toasts, removeToast } = useToast();
  const dojoOrb = useDojoOrb();

  // Orb reaction on each NEWLY-arrived toast.
  const seen = useRef<Set<number>>(new Set());
  useEffect(() => {
    for (const t of toasts) {
      if (seen.current.has(t.id)) continue;
      seen.current.add(t.id);
      if (t.level === 'error' || t.level === 'warning') dojoOrb.setEmotion('startled');
      else dojoOrb.pulse();
    }
    const present = new Set(toasts.map((t) => t.id));
    for (const id of [...seen.current]) if (!present.has(id)) seen.current.delete(id);
  }, [toasts, dojoOrb]);

  // Held red tint only while a card that needs the person (alertOrb) is on screen.
  const needsAlert = toasts.some((t) => t.alertOrb);
  useEffect(() => {
    dojoOrb.setAlert(needsAlert ? 1 : 0);
  }, [needsAlert, dojoOrb]);

  // The orb shows the note glyph inside the glass, from the most important active toast.
  useEffect(() => {
    const glyph = toasts.some((t) => t.level === 'error' || t.level === 'warning')
      ? 'alert'
      : toasts.some((t) => t.level === 'info' || t.level === 'success')
        ? 'check'
        : null;
    dojoOrb.setNoteGlyph(glyph);
  }, [toasts, dojoOrb]);

  // Release the tint + glyph if this surface unmounts (e.g. to a full page).
  useEffect(() => () => { dojoOrb.setAlert(0); dojoOrb.setNoteGlyph(null); }, [dojoOrb]);

  if (toasts.length === 0) return null;

  return (
    <div className="dojo3-notes" role="region" aria-label="Notifications">
      {toasts.map((t) => {
        const tier = t.level === 'success' ? 'info' : t.level === 'error' && !t.alertOrb ? 'warning' : t.level;
        return (
          <div key={t.id} className={`dojo3-note dojo3-note--${tier}`} role={t.level === 'error' ? 'alert' : 'status'}>
            <span className="dojo3-note__dot" aria-hidden="true" />
            <div className="dojo3-note__msg">
              <span>{t.message}</span>
            </div>
            <button
              type="button"
              className="dojo3-note__x"
              onClick={() => { t.onDismiss?.(); removeToast(t.id); }}
              aria-label="Dismiss notification"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}
