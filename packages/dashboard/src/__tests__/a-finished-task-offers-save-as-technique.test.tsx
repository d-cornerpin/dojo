// A finished task's detail window offers "Save as technique", which opens the new technique route for that task.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});

import * as api from '../lib/api';
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
import { ToastProvider } from '../hooks/useToast';
import { TaskDetailPanel } from '../pages/Tracker';

const task = {
  id: 't1',
  title: 'Write the guide',
  status: 'on_deck',
  priority: 'normal',
  assignedTo: '',
  evidence: [],
  dependsOn: [],
  notes: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  scheduledStart: null,
  repeatInterval: null,
  repeatUnit: null,
  repeatEndType: 'never',
  repeatEndValue: null,
  repeatDaysOfWeek: null,
  anchorTime: null,
  scheduleStatus: 'unscheduled',
  nextRunAt: null,
  isPaused: false,
  runCount: 0,
} as unknown as Task;

beforeEach(() => { vi.mocked(api.getTaskLog).mockResolvedValue({ ok: true, data: [] } as never); });
afterEach(() => { vi.clearAllMocks(); });

const Where = () => {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
};

const renderPanel = (status: string) => render(
  <ToastProvider>
    <MemoryRouter initialEntries={['/tracker']}>
      <Routes>
        <Route path="*" element={<>
          <Where />
          <TaskDetailPanel task={{ ...task, status } as Task} agents={[]} allTasks={[]} onClose={() => {}} onUpdate={() => {}} />
        </>} />
      </Routes>
    </MemoryRouter>
  </ToastProvider>,
);

describe('a finished task offers save as technique', () => {
  it('shows the link on a complete task and opens the new technique route for it', () => {
    renderPanel('complete');
    const link = screen.getByText('Save as technique');
    expect(link.getAttribute('href')).toBe('/techniques/new?task=t1');
    fireEvent.click(link);
    expect(screen.getByTestId('where').textContent).toBe('/techniques/new?task=t1');
  });
  it('shows no such link on an unfinished task', () => {
    for (const status of ['on_deck', 'in_progress']) {
      const { unmount } = renderPanel(status);
      expect(screen.queryByText('Save as technique')).toBeNull();
      unmount();
    }
  });
});
