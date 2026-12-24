// Closed, the About you, data, password and system prompt cards say their state and keep what was typed.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ logout: vi.fn() }) }));

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { ActiveAgentProvider } from '../components/ActiveAgentProvider';
import { ProfileTab } from '../components/settings/ProfileTab';
import { SecurityTab } from '../components/settings/SecurityTab';
import { AgentConfigPanel } from '../pages/AgentConfigPanel';

const unsaved = (head: HTMLElement) => head.closest('.fold')!.querySelector('[data-unsaved="true"]') !== null;
const head = (name: string) => screen.findByRole('button', { name });

describe('a closed card', () => {
  it('shows the first line of the profile and marks an edit that was not saved', async () => {
    vi.mocked(api).getIdentity.mockResolvedValue({ ok: true, data: { content: '# Owner\nLikes tea' } } as never);
    render(<ProfileTab />);
    const about = await head('About you');
    expect(await screen.findByText('Owner')).toBeTruthy();
    expect(about.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(about);
    fireEvent.change(screen.getByRole('textbox', { name: 'About you' }), { target: { value: 'MINE' } });
    fireEvent.click(about);
    expect(unsaved(about)).toBe(true);
    fireEvent.click(about);
    expect((screen.getByRole('textbox', { name: 'About you' }) as HTMLTextAreaElement).value).toBe('MINE');
  });

  it('counts the places data leaves to, and keeps Sign out beside the closed password card', async () => {
    vi.mocked(api).getDataExits.mockResolvedValue({ ok: true, data: [{ where: 'a.example.com', what: 'text' }] } as never);
    render(<SecurityTab />);
    expect(await screen.findByText('1 place')).toBeTruthy();
    const password = await head('Change password');
    expect(password.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('counts the lines of an agent\'s prompt', async () => {
    vi.mocked(api).getAgent.mockResolvedValue({ ok: true, data: { id: 'a1', name: 'Dock Desk', classification: 'ronin', status: 'idle', config: {}, permissions: {}, equippedTechniques: [] } } as never);
    vi.mocked(api).getAgentSystemPrompt.mockResolvedValue({ ok: true, data: { content: 'one\ntwo\n' } } as never);
    render(
      <MemoryRouter initialEntries={['/agents/a1']}><ToastProvider><ActiveAgentProvider>
        <Routes><Route path="/agents/:id" element={<AgentConfigPanel />} /></Routes>
      </ActiveAgentProvider></ToastProvider></MemoryRouter>,
    );
    expect(await screen.findByText('2 lines')).toBeTruthy();
    expect((await head('System prompt')).getAttribute('aria-expanded')).toBe('false');
  });
});
