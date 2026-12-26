import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';

vi.mock('../hooks/useWebSocket', async () => (await import('./helpers/stage-stubs')).socket);
vi.mock('../components/orb/OrbProvider', async () => (await import('./helpers/stage-stubs')).orbProvider);
vi.mock('../components/ActiveAgentProvider', async () => (await import('./helpers/stage-stubs')).activeAgent);
vi.mock('../components/RightDockProvider', async () => (await import('./helpers/stage-stubs')).dock);
vi.mock('../components/orb/DojoOrb', () => ({ DojoOrb: () => null }));
vi.mock('../components/orb/useOrbActivity', () => ({ useOrbActivity: () => {} }));
vi.mock('../components/TechniqueSessionProvider', () => ({ useTechniqueSession: () => ({ active: false }) }));
vi.mock('../components/PresenceProvider', () => ({ usePresence: () => ({ isAway: false }) }));
vi.mock('../components/ContextGauge', () => ({ ContextGauge: () => null }));

import { ToastProvider } from '../hooks/useToast';
import { Dojo3Stage } from '../components/Dojo3Stage';
import { PanelHead } from '../components/PanelHead';

let go: (path: string) => void;
const Shell = () => {
  go = useNavigate();
  const open = useLocation().pathname !== '/';
  return (
    <Dojo3Stage
      composer={<textarea aria-label="Message" />} agentName="Desk" isWorking={false} agentWorking={false} wordyMode={false}
      onToggleWordyMode={() => {}} onNewSession={() => {}} onVisit={() => {}} panel={open ? { content: <PanelHead title="Settings" /> } : null}
    >
      <button type="button">Copy</button>
    </Dojo3Stage>
  );
};
const mount = () => render(<MemoryRouter><ToastProvider><Shell /></ToastProvider></MemoryRouter>);
const chat = () => screen.getByRole('main');

describe('the keyboard with a page open', () => {
  it('goes from the menu to the page, leaves the chat inert, and comes back to the orb', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Dojo menu' }));
    const tab = screen.getByRole('button', { name: 'Settings' });
    tab.focus();
    fireEvent.click(tab);
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Settings' }));
    expect(chat().hasAttribute('inert')).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(chat().hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Dojo menu' }));
  });
  it('stays in the message box when a page opens by itself', () => {
    mount();
    const box = screen.getByRole('textbox', { name: 'Message' });
    box.focus();
    act(() => go('/settings'));
    expect(document.activeElement).toBe(box);
    act(() => go('/'));
    expect(document.activeElement).toBe(box);
  });
});
