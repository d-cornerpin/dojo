// A provider's models start closed with how many are on, open by a link, and keep what was typed.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  const ok = (data: unknown) => vi.fn(async () => ({ ok: true, data }));
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getSetting: ok({ value: null }),
    getAgent: ok({ modelId: 'm1' }),
    getModels: ok([{ id: 'm1', name: 'Flash', apiModelId: 'flash', providerId: 'p', capabilities: [], isEnabled: true, contextWindow: 64000 }]),
    getProviders: ok([{ id: 'p', name: 'DeepSeek', type: 'openai-compatible', isValidated: true }]),
  });
});

import { ToastProvider } from '../hooks/useToast';
import { Settings } from '../pages/Settings';

const show = (link = '') => render(<MemoryRouter initialEntries={[`/settings?tab=models${link}`]}><ToastProvider><Settings /></ToastProvider></MemoryRouter>);

describe("a provider's models", () => {
  it('start closed with their count, and keep the search words when closed again', async () => {
    show();
    const head = await screen.findByRole('button', { name: 'DeepSeek' });
    expect(head.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('1/1 on')).toBeTruthy();
    fireEvent.click(head);
    fireEvent.change(screen.getByRole('textbox', { name: 'Search models' }), { target: { value: 'coder' } });
    fireEvent.click(head);
    fireEvent.click(head);
    expect((screen.getByRole('textbox', { name: 'Search models' }) as HTMLInputElement).value).toBe('coder');
  });

  it('are opened by a link to the provider', async () => {
    show('&section=DeepSeek');
    await waitFor(() => expect(screen.getByRole('button', { name: 'DeepSeek' }).getAttribute('aria-expanded')).toBe('true'));
  });

  it('stay at the top while the page fills, until the person takes over', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    show('&section=DeepSeek');
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    const fill = () => document.querySelector('.settings-rail')!.prepend(document.createElement('p'));
    scroll.mockClear();
    fill();
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    fireEvent.wheel(window);
    scroll.mockClear();
    fill();
    await new Promise((done) => { setTimeout(done, 20); });
    expect(scroll).not.toHaveBeenCalled();
  });
});
