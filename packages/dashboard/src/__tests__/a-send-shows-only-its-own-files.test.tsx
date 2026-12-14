// A reply that shows one file and texts two people shows each file once, where it went: the shown
// file under the agent's words, the sent photo under the send that carried it, none under the other.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function' ? vi.fn(async () => ({ ok: true, data: [] })) : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
  stub.clearToken = vi.fn(() => undefined);
  return stub;
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket, WebSocketProvider: ({ children }: { children: ReactElement }) => children };
});
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const stub = fakeToast();
  return { useToast: () => stub.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { AuthProvider } from '../hooks/useAuth';
import { Chat } from '../pages/Chat';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { RightDockProvider } from '../components/RightDockProvider';
import { TechniqueSessionProvider } from '../components/TechniqueSessionProvider';
import { OrbProvider } from '../components/orb/OrbProvider';

const file = (name: string) => ({
  fileId: `id-${name}`, filename: name, mimeType: 'image/png', size: 9, path: `/home/.dojo/uploads/primary/x_${name}`, category: 'image',
});
const reply = {
  id: 'r1', role: 'assistant', createdAt: new Date().toISOString(), modelId: null, source: null, origin: null,
  conversationId: null, displayKind: null,
  content: JSON.stringify([
    { type: 'text', text: 'Here is the chart.' },
    { type: 'tool_use', id: 'c1', name: 'imessage_send', input: { recipient: 'a@example.com', message: 'running late' } },
    { type: 'tool_use', id: 'c2', name: 'imessage_send', input: { recipient: 'b@example.com', message: 'the photo', attachments: ['/tmp/photo.png'] } },
  ]),
  // chart.png came from show_to_user; photo.png is what the second send delivered.
  attachments: [file('chart.png'), file('photo.png')],
};

afterEach(() => { vi.resetAllMocks(); });

describe('a send shows only its own files', () => {
  it('puts the shown file under the words and the sent photo under its own send', async () => {
    vi.mocked(api).getAgent.mockImplementation((async (id: string) => ({
      ok: true, data: { id, name: id, status: 'idle', inFlight: { turn: 0, background: 0 } },
    })) as unknown as typeof api.getAgent);
    vi.mocked(api).getChatHistory.mockImplementation((async (_id: string, _l?: number, before?: string) => (
      { ok: true, data: before ? [] : [reply] }
    )) as unknown as typeof api.getChatHistory);
    render(
      <MemoryRouter>
        <AuthProvider><OrbProvider><ActiveAgentProvider>
          <RightDockProvider><TechniqueSessionProvider><Chat /></TechniqueSessionProvider></RightDockProvider>
        </ActiveAgentProvider></OrbProvider></AuthProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByText('the photo')).not.toBeNull());
    // Each bubble is one child of the reply's column.
    const imagesIn = (text: string) =>
      [...(screen.getByText(text).closest('.flex-col.gap-2 > div')?.querySelectorAll('img') ?? [])].map((i) => i.alt);
    expect(imagesIn('Here is the chart.')).toEqual(['chart.png']);
    expect(imagesIn('running late')).toEqual([]);
    expect(imagesIn('the photo')).toEqual(['photo.png']);
  });
});
