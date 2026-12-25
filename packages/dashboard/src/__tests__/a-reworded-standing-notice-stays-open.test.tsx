import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const handlers = vi.hoisted(() => new Map<string, (e: unknown) => void>());
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({
    subscribe: (type: string, cb: (e: unknown) => void) => { handlers.set(type, cb); return () => {}; },
    connectionStatus: 'connecting',
  }),
}));
vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);

import { orb } from './helpers/stage-stubs';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { GlobalAlerts } from '../App';

const viewport = (width: number) => (window as unknown as { happyDOM: { setViewport: (v: { width: number }) => void } }).happyDOM.setViewport({ width });
const say = (words: string) => act(() => {
  handlers.get('chat:error')?.({ type: 'chat:error', agentId: 'platform', error: words, severity: 'warning', cardKey: 'changes' });
});
afterEach(() => viewport(1024));

describe('a standing notice whose words change', () => {
  it('stays open as the same card and does not startle the orb again', () => {
    viewport(390);
    render(<ToastProvider><GlobalAlerts /><Dojo3Notifications /></ToastProvider>);
    say('1 change is waiting.');
    fireEvent.click(screen.getByText('1 change is waiting.'));
    say('2 changes are waiting.');
    expect(screen.getByRole('button', { name: '2 changes are waiting.' }).getAttribute('aria-expanded')).toBe('true');
    expect(orb.setEmotion).toHaveBeenCalledTimes(1);
  });
});
