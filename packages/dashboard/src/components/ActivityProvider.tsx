import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ActivitySummary } from '@dojo/shared';
import { getActivitySummary } from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';

// What the agents brought the owner, counted once for the tab, the menu, the page and the welcome.
export type ActivityState = ActivitySummary & { refresh: () => Promise<ActivitySummary | null> };

const NONE: ActivitySummary = { unread: 0, welcome: [], through: null };
const ActivityContext = createContext<ActivityState>({ ...NONE, refresh: async () => null });

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { subscribe, reconnectCount } = useWebSocket();
  const [summary, setSummary] = useState(NONE);
  const asked = useRef(0);
  const refresh = useCallback(async () => {
    const ask = ++asked.current;
    const res = await getActivitySummary();
    // Only the last question's answer counts; a failed one keeps what is shown.
    if (res.ok && ask === asked.current) setSummary(res.data);
    return res.ok ? res.data : null;
  }, []);

  useEffect(() => { void refresh(); }, [refresh, reconnectCount]);
  useEffect(() => subscribe('activity:changed', () => void refresh()), [subscribe, refresh]);
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
    };
  }, [refresh]);

  const value = useMemo(() => ({ ...summary, refresh }), [summary, refresh]);
  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}

export const useActivity = () => useContext(ActivityContext);
