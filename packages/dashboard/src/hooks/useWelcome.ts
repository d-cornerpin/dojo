import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import type { ActivityItem } from '@dojo/shared';
import { useActivity } from '../components/ActivityProvider';
import { useEscape } from '../lib/escape';
import { markGreeted } from '../lib/api';

/** What has his attention or his words already: nothing is put in front of it. */
const BUSY = '.dock-open, .voice-capsule.is-open, .report-preview, .composer[data-unsaved="true"]';

/** What came while he was away: asked for on a load and at his first sign after an absence, and standing until he turns
 *  to something. On another page it waits for the chat, unless he opens Activity first. `up` is true from the question
 *  on, so nothing is taken for read before the answer. */
export function useWelcome(pinned: RefObject<boolean>, agent: string | null) {
  const { refresh } = useActivity();
  const { pathname } = useLocation();
  const [items, setItems] = useState<ActivityItem[]>([]);
  const up = useRef(false);
  const waits = useRef(false);
  const place = useRef(pathname);
  place.current = pathname;
  const leave = useCallback(() => { up.current = false; setItems([]); }, []);
  const ask = useCallback(async () => {
    waits.current = place.current !== '/' && place.current !== '/activity';
    if (place.current !== '/') return;
    up.current = true;
    const found = await refresh();
    if (!up.current) return;
    if (found?.through != null && place.current === '/' && pinned.current && !document.querySelector(BUSY)) {
      setItems(found.welcome);
      void markGreeted(found.through);
    } else up.current = !!document.querySelector('.welcome');
  }, [refresh, pinned]);
  useEffect(leave, [leave, pathname, agent]);
  useEffect(() => { void ask(); }, [ask]);
  useEffect(() => {
    if (pathname === '/activity') waits.current = false;
    else if (pathname === '/' && waits.current) void ask();
  }, [pathname, ask]);
  useEscape(items.length > 0, leave);
  return { items, up, ask, leave };
}
