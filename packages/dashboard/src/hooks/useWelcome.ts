import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import type { ActivityItem } from '@dojo/shared';
import { useActivity } from '../components/ActivityProvider';
import { useRightDock } from '../components/RightDockProvider';
import { usePhone } from './useViewport';
import { useWebSocket } from './useWebSocket';
import { useEscape } from '../lib/escape';
import { markGreeted } from '../lib/api';

/** What has his attention or his words already: nothing is put in front of it. */
const BUSY = '.voice-capsule.is-open, .report-preview, .composer[data-unsaved="true"]';

/** What came while he was away: a load and his first sign after an absence are a return. It stays open until the chat
 *  stands before him, with its agent and canvas known, and the Dojo has answered; on a phone an open canvas has the
 *  screen. Opening Activity or sending spends it. `up` is true until then, so nothing is taken for read before it. */
export function useWelcome(pinned: RefObject<boolean>, agent: string | null) {
  const { refresh } = useActivity();
  const { pathname } = useLocation();
  const { reconnectCount } = useWebSocket();
  const { dock, known } = useRightDock();
  const covered = usePhone() && !!dock;
  const stands = pathname === '/' && known && !covered;
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [back, setBack] = useState<object | null>({});
  const up = useRef(true);
  up.current = !!back || items.length > 0;
  const hide = useCallback(() => setItems([]), []);
  const leave = useCallback(() => { setBack(null); setItems([]); }, []);
  const ask = useCallback(() => setBack({}), []);
  useEffect(hide, [hide, pathname, agent]);
  useEffect(() => {
    if (back && pathname === '/activity') setBack(null);
    if (!back || !stands) return;
    let current = true;
    void refresh().then((found) => {
      if (!current || !found) return;
      setBack(null);
      if (found.through == null || !pinned.current || document.querySelector(BUSY)) return;
      setItems(found.welcome);
      void markGreeted(found.through);
    });
    return () => { current = false; };
  }, [back, pathname, stands, reconnectCount, refresh, pinned]);
  useEscape(items.length > 0, hide);
  return { items, up, ask, hide, leave };
}
