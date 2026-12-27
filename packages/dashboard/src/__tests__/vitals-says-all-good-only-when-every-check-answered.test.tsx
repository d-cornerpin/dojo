import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { resetFrames } from './helpers/frames';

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
const answers = (data: unknown) => ({ ok: true, data }) as never;
const refused = { ok: false, error: 'x' } as never;
const page = () => render(<MemoryRouter><Health /></MemoryRouter>);

beforeEach(() => {
  resetFrames();
  mocked().getHealth.mockResolvedValue(answers({ uptime: 100, db: 'ok', agents: 1 }));
  mocked().getWatchdogStatus.mockResolvedValue(answers({ running: true, lastHeartbeat: null, lastAlert: null }));
  mocked().getIMBridgeStatus.mockResolvedValue(answers({ enabled: false, connected: false }));
  mocked().getResources.mockResolvedValue(answers({ memory: { used: 1, total: 2, percentage: 50 }, cpu: { usage: 1 } }));
  mocked().getWatcherStatus.mockResolvedValue(answers({ gmail: { enabled: false }, outlook: { enabled: false }, teams: { enabled: false } }));
  mocked().request.mockResolvedValue(answers([]));
});
afterEach(() => { vi.clearAllMocks(); });

describe('the Vitals badge', () => {
  it('says All good when the watchdog runs and every check answered', async () => {
    page();
    expect(await screen.findByText('All good')).toBeTruthy();
  });

  it('asks for a look when the watchdog is stopped', async () => {
    mocked().getWatchdogStatus.mockResolvedValue(answers({ running: false, lastHeartbeat: null, lastAlert: null }));
    page();
    expect(await screen.findByText('Needs a look')).toBeTruthy();
    expect(screen.queryByText('All good')).toBeNull();
  });

  it('asks for a look when the mail and Teams checks could not be read', async () => {
    mocked().getWatcherStatus.mockResolvedValue(refused);
    page();
    expect(await screen.findByText('Needs a look')).toBeTruthy();
    expect(screen.queryByText('All good')).toBeNull();
  });

  it('does not say All running when remote access could not be read', async () => {
    mocked().request.mockImplementation(async (path) => (path === '/system/tunnel' ? refused : answers([])));
    page();
    expect(await screen.findByText('Remote access unavailable')).toBeTruthy();
    expect(screen.queryByText('All running')).toBeNull();
  });

  it('asks for a look when the Google account could not be read, until a Retry works', async () => {
    mocked().request.mockImplementation(async (path) => (path === '/google/status' ? refused : answers([])));
    page();
    expect(await screen.findByText('Needs a look')).toBeTruthy();
    expect(screen.getByText('Google unavailable')).toBeTruthy();
    expect(screen.queryByText('All running')).toBeNull();

    mocked().request.mockResolvedValue(answers([]));
    fireEvent.click(screen.getByRole('button', { name: 'Retry', hidden: true }));
    expect(await screen.findByText('All good')).toBeTruthy();
    expect(screen.getByText('All running')).toBeTruthy();
  });

  it('says what could not be read, with a Retry, instead of showing it as empty', async () => {
    mocked().getProviderHealth.mockResolvedValue(refused);
    mocked().getLogs.mockResolvedValue(refused);
    page();
    expect(await screen.findByText('Needs a look')).toBeTruthy();
    expect(screen.getByText(/Could not load the providers/)).toBeTruthy();
    expect(screen.getByText(/Could not load the log/)).toBeTruthy();
    for (const empty of ['No providers configured.', 'No log entries', '0 entries']) {
      expect(screen.queryByText(empty)).toBeNull();
    }

    mocked().getProviderHealth.mockResolvedValue(answers([]));
    mocked().getLogs.mockResolvedValue(answers([]));
    for (const retry of screen.getAllByRole('button', { name: 'Retry' })) fireEvent.click(retry);
    expect(await screen.findByText('All good')).toBeTruthy();
    expect(screen.getByText('No log entries')).toBeTruthy();
    expect(screen.getByText('No providers configured.')).toBeTruthy();
  });
});
