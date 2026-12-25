import { useEffect, useRef, useState } from 'react';
import { useToast, type Toast, type ToastLevel } from '../hooks/useToast';
import { useDojoOrb } from './orb/OrbProvider';
import { Button, Icon, Pick } from './ui';

// The dojo3 notification surface: tiered glass cards under the orb that drive its reaction, fed by the
// shared toast queue (useToast). info/success: teal and a pulse; warning and a plain error: amber and a
// startle, gone by their time on screen; a card that needs the person to act (alertOrb) holds the orb red until acted
// on. A phone shows a standing card and a passing one, the rest on request; a card nobody can see keeps its time.

const TINT = { info: 'text-good', warning: 'text-warn', error: 'text-error' };
const LASTS: Record<ToastLevel, number> = { info: 10000, success: 10000, warning: 15000, error: 15000 };
const PHONE = '(max-width: 768px)';
const urgency = (t: Toast) => (t.level === 'error' ? 2 : t.level === 'warning' ? 1 : 0);

/** A phone's two: the most urgent card that stands, and under it the most urgent passing one. The sort keeps the
 *  order of arrival among equals. */
const onPhone = (toasts: Toast[]): Toast[] => {
  const order = [...toasts].sort((a, b) => urgency(b) - urgency(a));
  return [order.find((t) => t.sticky), order.find((t) => !t.sticky)].filter((t): t is Toast => t !== undefined);
};

const usePhone = () => {
  const [phone, setPhone] = useState(() => window.matchMedia(PHONE).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const read = () => setPhone(query.matches);
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, []);
  return phone;
};

/** One card. Its time runs only while it is on screen and not being read; `left` keeps what remains. */
function NoteCard({ toast: t, left, still, phone }: { toast: Toast; left: Map<number, number>; still: boolean; phone: boolean }) {
  const { removeToast } = useToast();
  const [open, setOpen] = useState(false);
  const held = still || open;
  useEffect(() => {
    if (t.sticky || held) return undefined;
    const ms = left.get(t.id) ?? LASTS[t.level];
    const from = Date.now();
    const timer = setTimeout(() => removeToast(t.id), ms);
    return () => { clearTimeout(timer); left.set(t.id, ms - (Date.now() - from)); };
  }, [t.id, t.sticky, t.level, held, left, removeToast]);

  const tier = t.level === 'success' ? 'info' : t.level === 'error' && !t.alertOrb ? 'warning' : t.level;
  return (
    <div className="toast" role={t.level === 'error' ? 'alert' : 'status'}>
      <Icon name={tier === 'info' ? 'check' : 'alert'} className={TINT[tier]} />
      {phone ? (
        <Pick className="flex-1" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className={open ? 'block' : 'line-clamp-2'}>{t.message}</span>
        </Pick>
      ) : <span>{t.message}</span>}
      <Button kind="icon" small aria-label="Dismiss notification" tip="Dismiss" onClick={() => { t.onDismiss?.(); removeToast(t.id); }}><Icon name="x" small /></Button>
    </div>
  );
}

export function Dojo3Notifications({ hidden = false }: { hidden?: boolean }) {
  const { toasts } = useToast();
  const dojoOrb = useDojoOrb();
  const phone = usePhone();
  const left = useRef(new Map<number, number>());
  const [all, setAll] = useState(false);
  if (all && toasts.length < 2) setAll(false);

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
  const listed = phone && all;
  const shown = phone && !all ? onPhone(toasts) : toasts;
  const others = toasts.length - shown.length;

  return (
    <div className={`dojo3-notes ${listed ? 'dojo3-notes--all' : ''}`} role="region" aria-label="Notifications">
      {shown.map((t) => (
        <NoteCard key={t.id} toast={t} left={left.current} still={hidden || listed} phone={phone} />
      ))}
      {(listed || others > 0) && (
        <Button small className="dojo3-notes__more" aria-expanded={listed} onClick={() => setAll(!all)}>
          {listed ? 'Show fewer' : `${others} more`}
        </Button>
      )}
    </div>
  );
}
