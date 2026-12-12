import { useEffect } from 'react';
import { useToast } from '../hooks/useToast';
import { getRecap } from '../lib/api';

const STORED_KEY = 'dojo_last_seen_at';

/** The stored last-seen time, or null: absent, empty, unparseable and a storage throw all read
 *  as "no gap", so a first visit on a device says nothing. */
const storedTime = (): number | null => {
  try {
    const raw = localStorage.getItem(STORED_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

/** Storage failures are swallowed: a private window should cost the recap, never the page. */
const stampNow = (): void => {
  try {
    localStorage.setItem(STORED_KEY, String(Date.now()));
  } catch {
  }
};

/** A quiet recap when the owner comes back: renders nothing. Asks the server what happened since
 *  the stored visit, raises the words as one informational toast, and stamps this visit on mount
 *  and whenever the tab goes hidden, so the next visit measures a gap. */
export const ReturnRecap = (): null => {
  const { addActionToast } = useToast();

  useEffect(() => {
    const since = storedTime();
    if (since !== null) {
      void getRecap(since).then((res) => {
        if (res.ok && res.data.words != null) {
          addActionToast({ message: res.data.words, dedupeKey: 'recap', level: 'info', needsAction: false });
        }
      });
    }
    stampNow();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stampNow();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [addActionToast]);

  return null;
};
