import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActivityFilter, ActivityItem, ActivityPage } from '@dojo/shared';
import * as api from '../lib/api';
import { useActivity } from '../components/ActivityProvider';

/** Two lists as one, newest first; of a row in both, the second's is kept. */
const merge = (a: ActivityItem[], b: ActivityItem[]) =>
  [...new Map([...a, ...b].map((i) => [i.id, i])).values()].sort((x, y) => y.seq - x.seq);

/** The rows of Activity for one filter and search. What arrives later joins them only while `settled` says that nobody
 *  is reading; else it waits, counted. `first` is a message to hold even when the newest page does not. */
export function useActivityList(filter: ActivityFilter, query: string, first: string | null, settled: () => boolean) {
  const activity = useActivity();
  const [page, setPage] = useState<ActivityPage | null>(null);
  const [arrived, setArrived] = useState({ n: 0, waits: false });
  const [error, setError] = useState<{ words: string; offline: boolean } | null>(null);
  const [busy, setBusy] = useState(true);
  const ticket = useRef(0);
  const newest = useRef(0);
  const wanted = useRef(first);

  const load = useCallback(async (before?: number) => {
    const mine = ++ticket.current;
    setBusy(true);
    const [answer, extra] = await Promise.all([
      api.getActivity(filter, query, before),
      wanted.current ? api.getActivityItem(wanted.current) : null,
    ]);
    if (mine !== ticket.current) return;
    setBusy(false);
    // No status: nothing answered at all.
    setError(answer.ok ? null : { words: answer.error, offline: answer.status === undefined });
    if (!answer.ok) { if (before === undefined) setPage(null); return; }
    wanted.current = null;
    const items = merge(answer.data.items, extra?.ok ? [extra.data] : []);
    if (before === undefined) { newest.current = Math.max(newest.current, items[0]?.seq ?? 0); setArrived({ n: 0, waits: false }); }
    setPage((shown) => ({ ...answer.data, items: before !== undefined && shown ? merge(shown.items, items) : items }));
  }, [filter, query]);

  useEffect(() => { void load(); }, [load]);

  // Something changed, here or on another device: every row shown is asked again.
  const update = async (shown: ActivityPage) => {
    const mine = ++ticket.current;
    const end = shown.next ?? 0;
    const linked = shown.items.find((i) => i.seq < end);
    const one = linked && await api.getActivityItem(linked.id);
    const now: ActivityItem[] = one?.ok ? [one.data] : [];
    let counts = { total: 0, open: 0 };
    for (let before: number | undefined; before === undefined || before > end;) {
      const r = await api.getActivity(filter, query, before);
      if (!r.ok || mine !== ticket.current) return;
      now.push(...r.data.items);
      counts = { total: r.data.total, open: r.data.open };
      before = r.data.next ?? 0;
    }
    // Only an answer that lands counts the change as heard: a load that overtakes this one leaves it to be asked again.
    known.current = activity;
    const fresh = new Map(now.map((i) => [i.id, i]));
    const news = now.filter((i) => i.seq > (shown.items[0]?.seq ?? 0));
    const joins = !shown.items.length || settled();
    if (joins && news.length) newest.current = Math.max(newest.current, news[0].seq);
    setArrived({ n: news.length, waits: !joins });
    // A row that is no longer answered is dealt with, under Open; elsewhere it has left, as a question does once it is dealt with.
    setPage((p) => p && { ...p, ...counts, items: merge(joins ? news : [], p.items.flatMap((i) => fresh.get(i.id) ?? (i.seq < end ? i : filter === 'open' ? { ...i, seen: true, asks: undefined, browser: undefined } : []))) });
  };
  const known = useRef(activity);
  useEffect(() => {
    if (busy || known.current === activity) return;
    if (page) { void update(page); return; }
    known.current = activity;
    void load();
  }, [activity, busy]);   // eslint-disable-line react-hooks/exhaustive-deps

  const mark = async (what: { ids: string[] } | { through: number }) => {
    const r = await api.markActivitySeen(what);
    if (r.ok) activity.refresh();
    return r;
  };

  return { page, arrived, error, busy, load, unread: activity.unread, markSeen: (item: ActivityItem) => mark({ ids: [item.id] }), markAll: () => mark({ through: newest.current }) };
}
