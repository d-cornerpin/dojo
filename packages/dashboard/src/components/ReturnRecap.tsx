import { useEffect } from 'react';
import { useToast } from '../hooks/useToast';
import { getRecap } from '../lib/api';

const STORED_KEY = 'dojo_last_seen_at';

const stampNow = (): void => {
  try {
    localStorage.setItem(STORED_KEY, String(Date.now()));
  } catch {
  }
};

/** On return, toasts what happened since the stored visit; stamps this visit on mount and when the tab hides. */
export const ReturnRecap = (): null => {
  const { addActionToast } = useToast();

  useEffect(() => {
    let since = NaN;
    try {
      since = Number(localStorage.getItem(STORED_KEY));
    } catch {
      // storage unavailable: no gap
    }
    if (Number.isFinite(since) && since > 0) {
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
