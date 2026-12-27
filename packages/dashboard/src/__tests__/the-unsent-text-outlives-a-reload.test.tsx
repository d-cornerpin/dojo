// What he wrote and did not send is still in the box after a reload, for that agent only, until he
// sends it or signs out.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    logout: vi.fn(async () => ({ ok: true })),
  });
});

import { ToastProvider } from '../hooks/useToast';
import { AuthProvider, useAuth } from '../hooks/useAuth';
import { Dojo3Composer } from '../components/Dojo3Composer';

const SignOut = () => { const { logout } = useAuth(); return <button onClick={() => { void logout(); }}>Sign out now</button>; };

const load = (agentId: string) => render(
  <AuthProvider><ToastProvider><SignOut /><Dojo3Composer agentId={agentId} onSend={() => {}} /></ToastProvider></AuthProvider>,
);
const box = () => screen.getByRole('textbox', { name: 'Message the Dojo' }) as HTMLTextAreaElement;
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const afterReload = (view: ReturnType<typeof load>, agentId: string) => { view.unmount(); return load(agentId); };

beforeEach(() => localStorage.clear());

describe('the unsent text', () => {
  it('is there after a reload, for the agent it was written for', () => {
    let view = load('a');
    write('a long message');
    view = afterReload(view, 'b');
    expect(box().value).toBe('');
    afterReload(view, 'a');
    expect(box().value).toBe('a long message');
  });

  it('is gone once it was sent', () => {
    const view = load('a');
    write('send me');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    afterReload(view, 'a');
    expect(box().value).toBe('');
  });

  it('is gone after signing out', async () => {
    const view = load('a');
    write('private');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out now' }));
    await vi.waitFor(() => expect(Object.values({ ...localStorage })).not.toContain('private'));
    afterReload(view, 'a');
    expect(box().value).toBe('');
  });
});
