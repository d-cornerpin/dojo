import { useEffect, useRef } from 'react';
import { useToast } from '../hooks/useToast';
import { useDojoOrb } from './orb/OrbProvider';
import { Button, Icon } from './ui';

// The dojo3 notification surface: tiered glass cards under the orb that drive its reaction, fed by the
// shared toast queue (useToast). info/success: teal and a pulse; warning and a plain error: amber and a
// startle, gone by their timer; a card that needs the person to act (alertOrb) holds the orb red until acted on.

const TINT = { info: 'text-good', warning: 'text-warn', error: 'text-error' };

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
          <div key={t.id} className="toast" role={t.level === 'error' ? 'alert' : 'status'}>
            <Icon name={tier === 'info' ? 'check' : 'alert'} className={TINT[tier]} />
            <span>{t.message}</span>
            <Button kind="icon" small aria-label="Dismiss notification" tip="Dismiss" onClick={() => { t.onDismiss?.(); removeToast(t.id); }}><Icon name="x" small /></Button>
          </div>
        );
      })}
    </div>
  );
}
