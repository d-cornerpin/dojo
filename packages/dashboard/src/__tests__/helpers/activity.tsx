import { beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ActivityItem } from '@dojo/shared';
import { Activity } from '../../pages/Activity';
import { ActivityProvider } from '../../components/ActivityProvider';
import { ToastProvider } from '../../hooks/useToast';

const stub = vi.hoisted(() => ({
  list: vi.fn(), one: vi.fn(), seen: vi.fn(), history: vi.fn(), select: vi.fn(), reply: vi.fn(), dock: vi.fn(), done: vi.fn(), back: vi.fn(),
  all: [] as unknown[], heard: {} as Record<string, () => void>,
}));
vi.mock('../../hooks/useWebSocket', () => {
  const subscribe = (type: string, heard: () => void) => { stub.heard[type] = heard; return () => {}; };
  return { useWebSocket: () => ({ subscribe, reconnectCount: 0 }) };
});
vi.mock('../../lib/api', () => ({
  markAskDone: stub.done, returnMac: stub.back, getActivity: stub.list, getActivityItem: stub.one, markActivitySeen: stub.seen, getChatHistory: stub.history,
  getActivitySummary: async () => ({ ok: true, data: { unread: (stub.all as ActivityItem[]).filter((i) => !i.seen).length, welcome: [], through: null } }),
  getAgents: async () => ({ ok: true, data: [] }),
}));
vi.mock('../../components/ActiveAgentProvider', () => ({ useActiveAgent: () => ({ primaryId: 'main', primaryName: 'Desk', selectAgent: stub.select, setReply: stub.reply }) }));
vi.mock('../../components/RightDockProvider', () => ({ useRightDock: () => ({ open: stub.dock }) }));

/** A message by its place in time: a higher number is newer. */
const item = (seq: number, more: Partial<ActivityItem> = {}): ActivityItem => ({
  id: `m${seq}`, seq, agentId: 'helper', agentName: 'Helper', agentEnded: false, text: `Message ${seq}`,
  at: new Date(2026, 5, 1, 9, 0, seq).getTime(), seen: false, repliedAt: null, files: [], ...more,
});

/** A small server over `stub.all`: filters, searches, pages by two and keeps what was seen. */
const serve = (...items: ActivityItem[]) => { stub.all = items; };
beforeEach(() => {
  vi.clearAllMocks();
  serve();
  const all = () => stub.all as ActivityItem[];
  stub.list.mockImplementation(async (filter: string, q: string, before = Infinity) => {
    const open = (i: ActivityItem) => !i.seen || !!i.asks;
    const fit = all().filter((i) => (filter !== 'open' || open(i)) && (filter !== 'files' || i.files.length) && i.text.includes(q))
      .sort((a, b) => b.seq - a.seq).filter((i) => i.seq < before);
    const items = fit.slice(0, 2);
    return { ok: true, data: { items, next: fit.length > 2 ? items[1].seq : null, total: all().length, open: all().filter(open).length } };
  });
  stub.one.mockImplementation(async (id: string) => ({ ok: true, data: all().find((i) => i.id === id) }));
  stub.seen.mockImplementation(async (what: { ids?: string[]; through?: number }) => {
    serve(...all().map((i) => (what.ids?.includes(i.id) || i.seq <= (what.through ?? 0) ? { ...i, seen: true } : i)));
    return { ok: true, data: null };
  });
  stub.history.mockResolvedValue({ ok: true, data: [] });
});

const Where = () => { const { pathname } = useLocation(); return <output data-testid="where">{pathname}</output>; };
async function show(path = '/activity') {
  await act(async () => {
    render(<MemoryRouter initialEntries={[path]}><ToastProvider><ActivityProvider><Activity /><Where /></ActivityProvider></ToastProvider></MemoryRouter>);
  });
}
const press = async (el: HTMLElement) => { await act(async () => { el.focus(); el.click(); }); };
const row = (text: string) => screen.getByRole('button', { name: new RegExp(text) });
const rows = () => screen.queryAllByRole('article').map((a) => a.id.replace('activity-', ''));
const changed = async () => { await act(async () => { stub.heard['activity:changed'](); }); };

export { changed, item, press, row, rows, serve, show, stub };
