// The Activity page over the Chat, inside the providers App.tsx gives them, with a way to show another agent.
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import type { ActivityItem } from '@dojo/shared';
import * as api from '../../lib/api';
import { AuthProvider } from '../../hooks/useAuth';
import { ToastProvider } from '../../hooks/useToast';
import { Chat } from '../../pages/Chat';
import { Activity } from '../../pages/Activity';
import { ActiveAgentProvider, useActiveAgent } from '../../components/ActiveAgentProvider';
import { RightDockProvider } from '../../components/RightDockProvider';
import { TechniqueSessionProvider } from '../../components/TechniqueSessionProvider';
import { OrbProvider } from '../../components/orb/OrbProvider';

const asked: ActivityItem = {
  id: 'm1', seq: 1, agentId: 'helper', agentName: 'Helper', agentEnded: false, text: 'Which **train**?',
  at: new Date(2026, 5, 1, 9, 0).getTime(), seen: true, repliedAt: null, files: [],
};

function Controls() {
  const { selectAgent } = useActiveAgent();
  const navigate = useNavigate();
  return (<>
    <button onClick={() => { selectAgent(null); }}>show-main</button>
    <button onClick={() => navigate('/activity')}>show-activity</button>
  </>);
}

function Shell() {
  const { pathname } = useLocation();
  return (<><Chat panel={pathname === '/activity' ? { content: <Activity /> } : null} /><Controls /></>);
}

/** The server: one message from a helper (or a gone one), the helper itself alive. */
function serveMessage(more: Partial<ActivityItem> = {}) {
  const item = { ...asked, ...more };
  vi.mocked(api.getActivity).mockResolvedValue({ ok: true, data: { items: [item], next: null, total: 1, unread: 0 } });
  vi.mocked(api.getActivitySummary).mockResolvedValue({ ok: true, data: { unread: 0, welcome: [], through: null } });
  vi.mocked(api.getSetting).mockImplementation(async (key: string) => ({ ok: true, data: { key, value: key === 'primary_agent_id' ? 'main' : 'Desk' } }));
  vi.mocked(api.getAgent).mockImplementation(async (id: string) => ({ ok: true, data: { id, name: 'Helper', status: 'idle' } }) as never);
  vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, data: {} } as never);
}

const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;
const type = (words: string) => fireEvent.change(box(), { target: { value: words } });
const send = () => fireEvent.keyDown(box(), { key: 'Enter' });

/** From the Activity page: open the message and press its answer button. */
async function answer(button = 'Reply to Helper') {
  fireEvent.click(await screen.findByRole('button', { name: /Which train/ }));
  fireEvent.click(screen.getByRole('button', { name: button }));
  await waitFor(() => screen.getByRole('button', { name: 'Remove message reference' }));
}

const open = () => render(
  <MemoryRouter initialEntries={['/activity']}>
    <AuthProvider><ToastProvider><OrbProvider><ActiveAgentProvider>
      <RightDockProvider><TechniqueSessionProvider><Shell /></TechniqueSessionProvider></RightDockProvider>
    </ActiveAgentProvider></OrbProvider></ToastProvider></AuthProvider>
  </MemoryRouter>,
);
const tag = () => document.querySelector('.reply-tag')?.textContent ?? null;

export { answer, box, open, send, serveMessage, tag, type };
