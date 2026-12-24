// Escape closes the innermost open thing only: a card's question first, then the opened card, then the panel.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Task } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { Card } from './helpers/tracker';
import { Dialog } from '../components/ui';
import { ToastProvider } from '../hooks/useToast';
import { useEscape } from '../lib/escape';

const task = {
  id: 't1', title: 'Call the caterer', priority: 'normal', status: 'on_deck', hold: null, holdReason: null,
  scheduleStatus: 'unscheduled', runCount: 0, repeatInterval: null, repeatUnit: null, repeatDaysOfWeek: null,
  nextRunAt: null, pausedUntil: null, assignedTo: null, assignedToName: null, assignedToGroup: null,
  updatedAt: '2026-10-30T00:00:00Z', lastMovedAt: '2026-10-30T00:00:00Z',
} as unknown as Task;

// Stands where the stage's panel stands: the outermost layer.
const Panel = ({ onClose, children }: { onClose: () => void; children: ReactNode }) => { useEscape(true, onClose, true); return <section>{children}</section>; };

describe('Escape', () => {
  it('closes a card\'s question, then the card, then the panel they are in', () => {
    const closePanel = vi.fn();
    render(<ToastProvider><Panel onClose={closePanel}><Card task={task} /></Panel></ToastProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Call the caterer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this task?')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('Delete this task?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(closePanel).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it('stays with a dialog that may not close now, and does not reach the panel behind it', () => {
    const closePanel = vi.fn();
    const closeDialog = vi.fn();
    render(<Panel onClose={closePanel}><Dialog onClose={closeDialog} title="Saving" locked><p>Saving</p></Dialog></Panel>);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeDialog).not.toHaveBeenCalled();
    expect(closePanel).not.toHaveBeenCalled();
  });
});
