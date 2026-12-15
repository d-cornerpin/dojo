// The Vitals page lists what agents did in the last 7 days that the owner did not start at the
// dashboard: when, which agent, what started it, what it did, how it ended. Facts only. A failed
// read says so; it never shows the empty-list sentence, which would claim "nothing ran".

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

// The permissive factory the smoke floor uses: every exported FUNCTION answers
// `{ ok: true, data: [] }`, every exported constant stays real.
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { Health } from '../pages/Health';

const mocked = () => vi.mocked(api);

const oneTurn = {
  agentId: 'a1',
  agentName: 'Helper',
  turnNumber: 1,
  startedAt: '2026-12-10 09:00:00',
  origin: 'a schedule: "Morning digest"',
  tools: ['web_search'],
  ended: 'finished',
};

// The permissive `data: []` is a truthy value with no fields; the doors the Vitals
// page reads by shape get the same answers the other Vitals tests use.
const HEALTH = { uptime: 3600, db: 'ok', agents: 3, memory: { used: 100, total: 1000 } };
const WATCHDOG = { running: true, lastHeartbeat: '2026-01-01T00:00:00.000Z', lastAlert: null };
const IM_BRIDGE = { enabled: false, connected: false };
const noWatcher = { enabled: false };
const WATCHERS = { gmail: noWatcher, outlook: noWatcher, teams: noWatcher };

beforeEach(() => {
  resetFrames();
  vi.clearAllMocks();
  vi.mocked(api).getLogs.mockResolvedValue({ ok: true, data: [] } as never);
  vi.mocked(api).getHealth.mockResolvedValue({ ok: true, data: HEALTH } as never);
  vi.mocked(api).getResources.mockResolvedValue({ ok: false, error: 'down' } as never);
  vi.mocked(api).getWatchdogStatus.mockResolvedValue({ ok: true, data: WATCHDOG } as never);
  vi.mocked(api).getIMBridgeStatus.mockResolvedValue({ ok: true, data: IM_BRIDGE } as never);
  vi.mocked(api).getWatcherStatus.mockResolvedValue({ ok: true, data: WATCHERS } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const renderVitals = async () => {
  render(
    <MemoryRouter>
      <Health />
    </MemoryRouter>,
  );
  await screen.findByText(/While you were away/);
};

describe('the Vitals page shows what ran while you were away', () => {
  it('lists the turn the server sends: when, agent, origin, tools, ended', async () => {
    mocked().getUnattendedWork.mockResolvedValue({ ok: true, data: { turns: [oneTurn] } } as never);
    await renderVitals();

    expect(screen.getByText(/While you were away/), 'the section names itself').toBeTruthy();
    expect(await screen.findByText(/Morning digest/), 'what started the turn is shown').toBeTruthy();
    expect(screen.getByText('Helper'), 'the agent that ran is named').toBeTruthy();
    expect(screen.getByText('Did: searched the web'), 'the tool shows as a friendly phrase').toBeTruthy();
    expect(screen.getByText(/2026/), 'the row shows some time text for that instant').toBeTruthy();
    expect(await screen.findByText('finished'), 'how it ended is shown').toBeTruthy();
  });

  it('a turn that called no tool still has its five cells, the ended word last', async () => {
    mocked().getUnattendedWork.mockResolvedValue({ ok: true, data: { turns: [{ ...oneTurn, tools: [] }] } } as never);
    await renderVitals();

    const ended = await screen.findByText('finished');
    const row = ended.parentElement;
    expect(row?.children, 'the row is five cells wide').toHaveLength(5);
    expect(row?.lastElementChild, 'the ended word is the last cell').toBe(ended);
    expect(screen.queryByText(/Did:/), 'nothing claims a tool ran').toBeNull();
  });

  it('an empty list reads as nothing ran, not as a failure', async () => {
    mocked().getUnattendedWork.mockResolvedValue({ ok: true, data: { turns: [] } } as never);
    await renderVitals();

    expect(screen.getByText('Nothing ran without you in this time.')).toBeTruthy();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it('a failed read says so and does NOT show the empty-list sentence', async () => {
    mocked().getUnattendedWork.mockResolvedValue({ ok: false, error: 'x' } as never);
    await renderVitals();

    expect(screen.getByText(/Could not load/)).toBeTruthy();
    expect(screen.queryByText(/Nothing ran/)).toBeNull();
  });
});
