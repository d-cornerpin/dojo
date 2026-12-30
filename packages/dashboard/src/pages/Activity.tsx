import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { ActivityFilter, ActivityItem } from '@dojo/shared';
import { useActiveAgent } from '../components/ActiveAgentProvider';
import { ActivityRow } from '../components/ActivityRow';
import { PanelHead } from '../components/PanelHead';
import { useActivityList } from '../hooks/useActivityList';
import { useAgentHues } from '../hooks/useAgentHues';
import { useToast } from '../hooks/useToast';
import { markAskDone, returnMac } from '../lib/api';
import { dayName } from '../lib/dates';
import { useEscape } from '../lib/escape';
import { Button, Count, Icon, LoadFailed, Loading, Search, Tabs, type IconName } from '../components/ui';

/** The page with nothing to list: why, and the way on. */
const Nothing = ({ icon, title, hint, action, onAction }: { icon: IconName; title: string; hint: string; action: string; onAction: () => void }) => (
  <div className="activity__nothing" role="status">
    <Icon name={icon} /><h3>{title}</h3><p>{hint}</p><Button onClick={onAction}>{action}</Button>
  </div>
);

/** Asks for the older rows when it comes into view, or when it is pressed. */
function Older({ busy, load }: { busy: boolean; load: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy || typeof IntersectionObserver === 'undefined') return;
    const watch = new IntersectionObserver(([seen]) => { if (seen.isIntersecting) load(); });
    watch.observe(end.current!);
    return () => watch.disconnect();
  }, [busy, load]);
  return <div ref={end} className="activity__older"><Button busy={busy} onClick={load}>Older messages</Button></div>;
}

export function Activity() {
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<ActivityFilter>('open');
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState(params.get('open'));
  const root = useRef<HTMLDivElement>(null);
  const panel = () => root.current?.closest('.dojo3-panel');
  const { page, arrived, error, busy, load, unread, markSeen, markAll } = useActivityList(filter, query, openId,
    () => !openId && !typed && !panel()?.scrollTop);
  const { primaryId, primaryName, selectAgent, setReply } = useActiveAgent();
  const hueOf = useAgentHues();
  const navigate = useNavigate();
  const toast = useToast();

  // One question for a word, not one a letter.
  useEffect(() => {
    const wait = setTimeout(() => setQuery(typed.trim()), typed ? 200 : 0);
    return () => clearTimeout(wait);
  }, [typed]);

  // Under Open a message he has seen stays while he reads it or it waits on him, and goes when he moves on.
  const rows = (page?.items ?? []).filter((i) => filter !== 'open' || !i.seen || i.asks || i.id === openId);
  const opened = rows.find((i) => i.id === openId);
  const seen = (item: ActivityItem) => { if (!item.seen) void markSeen(item); };
  useEffect(() => { if (opened) seen(opened); }, [opened?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Closing a row that then leaves the list hands the keyboard to the next one, or to the filters.
  const heir = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (heir.current === null) return;
    root.current?.querySelector<HTMLElement>(heir.current)?.focus({ preventScroll: true });
    heir.current = null;
  }, [openId]);
  const close = () => {
    if (filter === 'open' && opened?.seen && !opened.asks) {
      const at = rows.indexOf(opened);
      const next = rows[at + 1] ?? rows[at - 1];
      heir.current = next ? `[id="activity-${next.id}"] button` : '[role="tab"][aria-selected="true"]';
    }
    setOpenId(null);
  };
  useEscape(!!opened, close);

  const show = (next: ActivityFilter, words = typed) => {
    setOpenId(null);
    setTyped(words);
    if (next === filter && words === typed) void load(); else setFilter(next);
    panel()?.scrollTo?.({ top: 0 });
  };
  const bringIn = () => {
    show(filter);
    root.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  };
  const showAll = (words = '') => { show('all', words); root.current?.querySelector('input')?.focus({ preventScroll: true }); };
  const reply = (item: ActivityItem) => {
    seen(item);
    // An ended agent's message is asked about in the main agent's chat.
    setReply(item.agentEnded ? primaryId ?? 'primary' : item.agentId,
      { id: item.id, at: item.at, text: item.text.replace(/\s+/g, ' ').slice(0, 200), from: item.agentEnded ? item.agentName : null });
    selectAgent(item.agentEnded || item.agentId === primaryId ? null : { id: item.agentId, name: item.agentName, hue: hueOf(item.agentId) ?? undefined });
    navigate('/');
  };
  const done = async (item: ActivityItem, send = markAskDone) => {
    const r = await send(item.id);
    if (r.ok) seen(item); else toast.error(r.error);
  };
  const seeAll = async () => {
    const r = await markAll();
    if (!r.ok) { toast.error(r.error); return; }
    if (filter === 'open') setOpenId(null);
    toast.success('All messages marked seen');
    void load();
  };

  const days: Array<{ name: string; items: ActivityItem[] }> = [];
  for (const item of rows) {
    const name = dayName(new Date(item.at));
    if (days.at(-1)?.name === name) days.at(-1)!.items.push(item); else days.push({ name, items: [item] });
  }
  const newWords = `${arrived.n} new message${arrived.n === 1 ? '' : 's'}`;
  const older = () => { if (page?.next != null) void load(page.next); };

  return (
    <div ref={root} className="activity">
      <PanelHead title="Activity" meta={page && `${page.total} message${page.total === 1 ? '' : 's'}`}>
        {unread > 0 && <Button onClick={() => void seeAll()}>Mark all seen</Button>}
      </PanelHead>
      {page?.total !== 0 && (
        <div className="activity__bar">
          <Tabs large label="Filter" value={filter} onChange={(f) => show(f)} options={[
            { v: 'open', l: 'Open', mark: <Count n={page?.open ?? 0} what="open" /> }, { v: 'all', l: 'All' }, { v: 'files', l: 'Files' }]} />
          <Search label="Search activity" value={typed} onChange={(words) => show(filter, words)} />
        </div>
      )}
      <div className="activity__arrived" role="status">
        {arrived.n > 0 && (arrived.waits ? <Button onClick={bringIn}>{newWords}</Button> : <span className="sr-only">{newWords}</span>)}
      </div>
      <div className="activity__days" aria-busy={busy}>
        {days.map((day) => (
          <section key={day.name} aria-label={day.name}>
            <h3 className="t-label activity__day">{day.name}</h3>
            <div className="activity__group">
              {day.items.map((item) => (
                <ActivityRow key={item.id} item={item} hue={hueOf(item.agentId)} mainAgent={primaryName}
                  open={item.id === openId} onToggle={() => (item.id === openId ? close() : setOpenId(item.id))} onSeen={() => seen(item)} onReply={() => reply(item)} onDone={() => void done(item)} onReturn={() => void done(item, returnMac)} />
              ))}
            </div>
          </section>
        ))}
        {!page && busy && <Loading />}
        {error?.offline && !page ? <Nothing icon="alert" title="Waiting for your Dojo" hint="It can’t be reached right now. Your messages are safe and come back with it." action="Try again" onAction={() => void load()} />
          : error ? <LoadFailed what={page ? 'older messages' : 'activity'} error={error.words} onRetry={() => (page ? older() : void load())} />
          : page?.next != null && <Older busy={busy} load={older} />}
        {page && page.next === null && rows.length === 0 && !error && (page.total === 0
          ? <Nothing icon="history" title="No activity yet" hint="When an agent leaves you a message or a file, you’ll find it here." action="Back to chat" onAction={() => navigate('/')} />
          : query ? <Nothing icon="search" title="No matches" hint="Try an agent’s name, a word from the message or a filename." action={filter === 'all' ? 'Show all activity' : 'Search all activity'} onAction={() => showAll(filter === 'all' ? '' : typed)} />
          : filter === 'files' ? <Nothing icon="file" title="No files yet" hint="Every other message is still in All." action="Show all activity" onAction={() => showAll()} />
          : <Nothing icon="history" title="You’re all caught up" hint="Earlier messages are still in All." action="Show all activity" onAction={() => showAll()} />)}
      </div>
    </div>
  );
}
