import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useToast, type Toast, type ToastLevel } from '../hooks/useToast';
import { useDojoOrb } from './orb/OrbProvider';
import { Button, Icon, Pick } from './ui';

// The dojo3 notification surface: tiered glass cards under the orb that drive its reaction, fed by the
// shared toast queue (useToast). info/success: teal and a pulse; warning and a plain error: amber and a
// startle, gone by their time on screen; a card that needs the person to act (alertOrb) holds the orb red until acted
// on. The most urgent stand first. A phone shows a standing card and a passing one, the rest on request; a card
// nobody can see keeps its time.

const TINT = { info: 'text-good', warning: 'text-warn', error: 'text-error' };
const LASTS: Record<ToastLevel, number> = { info: 10000, success: 10000, warning: 15000, error: 15000 };
const PHONE = '(max-width: 768px)';
const urgency = (t: Toast) => (t.alertOrb ? 3 : t.level === 'error' ? 2 : t.level === 'warning' ? 1 : 0);

/** A phone's two: the most urgent card that stands, and under it the most urgent passing one. */
const onPhone = (order: Toast[]): Toast[] =>
  [order.find((t) => t.sticky), order.find((t) => !t.sticky)].filter((t): t is Toast => t !== undefined);

const useViewport = (media: string) => {
  const [matches, setMatches] = useState(() => window.matchMedia(media).matches);
  useEffect(() => {
    const query = window.matchMedia(media);
    const read = () => setMatches(query.matches);
    query.addEventListener('change', read);
    return () => query.removeEventListener('change', read);
  }, [media]);
  return matches;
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
  const phone = useViewport(PHONE);
  const low = useViewport('(max-height: 620px)');
  const left = useRef(new Map<number, number>());
  const [all, setAll] = useState(false);
  if (all && toasts.length < 2) setAll(false);

  const cards = useRef<HTMLDivElement>(null);
  const [unseen, setUnseen] = useState(0);   // cards of the list that are not whole in its view, a bit for each

  // Orb reaction on each NEWLY-arrived toast; one that needs the person brings a scrolled list back to its top,
  // unless the pointer or the keyboard is in it.
  const seen = useRef<Set<number>>(new Set());
  useEffect(() => {
    for (const t of toasts) {
      if (seen.current.has(t.id)) continue;
      seen.current.add(t.id);
      if (t.alertOrb && cards.current && !cards.current.matches(':hover, :focus-within')) cards.current.scrollTop = 0;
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

  // The room keeps as much space free as the cards need; a card the list has no room for counts as one of the others.
  useLayoutEffect(() => {
    const list = cards.current;
    if (!list) return undefined;
    const room = list.closest<HTMLElement>('.room');
    const measure = () => {
      const stack = [...list.children] as HTMLElement[];
      const top = stack[0].offsetTop;
      const button = list.nextElementSibling;
      const more = button instanceof HTMLElement ? button.offsetHeight + 6 : 0;
      const last = stack[stack.length - 1];
      room?.style.setProperty('--notes-h', `${last.offsetTop + last.offsetHeight - top + more + 8}px`);
      const from = top + list.scrollTop;
      const to = from + list.clientHeight;
      let bits = 0;
      stack.forEach((card, i) => {
        const { offsetTop: y, offsetHeight: h } = card;
        const cut = Math.min(y + h, to) - Math.max(y, from) < Math.min(h, to - from) - 4;
        if (cut) bits |= 1 << i;
        // No card is cut through its words at the end of the closed list, but one that is being used stays.
        card.style.visibility = cut && !all && y > from && !card.matches(':hover, :focus-within') ? 'hidden' : '';
      });
      // A notice longer than the list ends under a whole line, not on the tops of the next.
      list.style.clipPath = !all && list.scrollTop < 1 && stack[0].offsetHeight > list.clientHeight + 4 ? 'inset(0 0 4px)' : '';
      setUnseen(bits);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const box of [list, ...list.children]) observer.observe(box);
    list.addEventListener('scroll', measure);
    return () => { observer.disconnect(); list.removeEventListener('scroll', measure); };
  }, [toasts, all, phone, low]);

  if (toasts.length === 0) return null;
  // The sort keeps the order of arrival among equals.
  const order = [...toasts].sort((a, b) => urgency(b) - urgency(a));
  const listed = all;
  const preview = phone || low ? onPhone(order) : order;
  const shown = all ? order : preview.slice(0, low ? 1 : 3);
  const others = all ? 0 : toasts.length - shown.length + shown.filter((_, i) => unseen >> i & 1).length;

  return (
    <div aria-hidden={hidden} className={`dojo3-notes ${listed ? 'dojo3-notes--all' : ''}`} role="region" aria-label="Notifications">
      <div ref={cards} className="dojo3-notes__cards">
        {shown.map((t, i) => (
          <NoteCard key={t.id} toast={t} left={left.current} still={hidden || listed || !!(unseen >> i & 1)} phone={phone || low} />
        ))}
      </div>
      {(listed || others > 0) && (
        <Button small className="dojo3-notes__more" aria-expanded={listed} onClick={() => setAll(!all)}>
          {listed ? 'Show fewer' : `${others} more`}
        </Button>
      )}
    </div>
  );
}
