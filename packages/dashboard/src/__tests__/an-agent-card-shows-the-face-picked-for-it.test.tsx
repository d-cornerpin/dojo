// An agent card shows the face picked for it, when the stored face is one of the six.
// Anything else in config.face (an unknown face, a non-string) falls back to the first letter of the name.
// The avatar's picker offers the six faces and a Letter swatch to every agent, and the hues to a non-primary one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import type { AgentDetail } from '@dojo/shared';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { AgentCard } from '../components/AgentCard';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { AuthProvider } from '../hooks/useAuth';
import { byTip } from './helpers/by-tip';

const agent = (over: Partial<AgentDetail> = {}): AgentDetail => ({
  id: 'a1', name: 'Kite', modelId: 'auto', status: 'idle', config: { orbHue: 172 }, agentType: 'standard', classification: 'ronin',
  createdAt: '', updatedAt: '', model: null, messageCount: 0, uptime: 0, permissions: null, toolsPolicy: null, equippedTechniques: [],
  ...over,
} as unknown as AgentDetail);

beforeEach(() => {
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { key: 'setting', value: '' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

const show = (a: AgentDetail) => render(
  <MemoryRouter><AuthProvider><ActiveAgentProvider>
    <AgentCard agent={a} models={[]} providerNameById={{}} onModelChanged={() => undefined} open onToggle={() => undefined} />
  </ActiveAgentProvider></AuthProvider></MemoryRouter>,
);

// The avatar box on the card, whatever it shows.
const avatar = () => document.querySelector('.agent-card__avatar');

describe('the card avatar face', () => {
  it('a stored face among the six replaces the letter', () => {
    show(agent({ config: { orbHue: 172, face: '😉' } }));
    expect(avatar()?.textContent).toBe('😉');
    expect(screen.queryByText('K')).toBeNull();
  });

  it('a stored face outside the six shows the letter', () => {
    show(agent({ config: { orbHue: 172, face: '💥' } }));
    expect(avatar()?.textContent).toBe('K');
  });

  it('a non-string stored face shows the letter', () => {
    show(agent({ config: { orbHue: 172, face: 7 } }));
    expect(avatar()?.textContent).toBe('K');
  });

  it('a name that begins with an emoji shows the whole emoji', () => {
    show(agent({ name: '\u{1F98A} Fox' }));
    expect(avatar()?.textContent).toBe('\u{1F98A}');
  });

  it('an agent with no stored face shows the letter', () => {
    show(agent({ config: { orbHue: 172 } }));
    expect(avatar()?.textContent).toBe('K');
  });
});

describe('picking a face on the card', () => {
  beforeEach(() => {
    vi.mocked(api.updateAgentConfig).mockResolvedValue({ ok: true, data: [] } as never);
  });

  // The six face swatches in the open popover, in palette order.
  const faceSwatches = () => screen.getAllByRole('menuitemradio', { name: /^Face/ });

  it('picking a face saves it and shows it at once', () => {
    show(agent());
    fireEvent.click(byTip('Change color or face'));
    fireEvent.click(faceSwatches().find((b) => b.textContent === '😴')!);
    expect(api.updateAgentConfig).toHaveBeenCalledWith('a1', { config: { face: '😴' } });
    expect(avatar()?.textContent).toBe('😴');
  });

  it('a refused face says why and the old face is shown again', async () => {
    vi.mocked(api.updateAgentConfig).mockResolvedValue({ ok: false, error: 'denied' } as never);
    show(agent({ config: { orbHue: 172, face: '😉' } }));
    fireEvent.click(byTip('Change color or face'));
    fireEvent.click(faceSwatches().find((b) => b.textContent === '😴')!);
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: 'denied' }));
    expect(avatar()?.textContent).toBe('😉');
  });

  it('picking Letter saves face null and shows the letter again', () => {
    show(agent({ config: { orbHue: 172, face: '😴' } }));
    fireEvent.click(byTip('Change color or face'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Letter' }));
    expect(api.updateAgentConfig).toHaveBeenCalledWith('a1', { config: { face: null } });
    expect(avatar()?.textContent).toBe('K');
  });

  it('the main agent picker offers the faces and no colour', async () => {
    vi.mocked(api.getSetting).mockImplementation(async (key: string) => ({ ok: true, data: { key, value: key === 'primary_agent_id' ? 'a1' : '' } }) as never);
    show(agent());
    await waitFor(() => expect(byTip('Change face')).toBeTruthy());
    fireEvent.click(byTip('Change face'));
    expect(faceSwatches()).toHaveLength(6);
    expect(screen.getByRole('menuitemradio', { name: 'Letter' })).toBeTruthy();
    expect(screen.queryByRole('menuitemradio', { name: 'Rose' })).toBeNull();
  });

  it('a non-primary picker offers the colours and the faces', () => {
    show(agent());
    fireEvent.click(byTip('Change color or face'));
    expect(screen.getByRole('menuitemradio', { name: 'Rose' })).toBeTruthy();
    expect(faceSwatches()).toHaveLength(6);
    expect(screen.getByRole('menuitemradio', { name: 'Letter' })).toBeTruthy();
  });
});
