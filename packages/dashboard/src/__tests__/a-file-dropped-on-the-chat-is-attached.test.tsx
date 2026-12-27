// A file dropped anywhere on the room's main column is attached; a drag without files is left alone.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  return { useWebSocket: fakeUseWebSocket };
});
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import { ToastProvider } from '../hooks/useToast';
import { Dojo3Composer } from '../components/Dojo3Composer';

const mount = () => render(
  <ToastProvider>
    <div className="dojo3-stage__main">
      <p>an answer in the chat</p>
      <Dojo3Composer agentId="primary" onSend={() => {}} />
    </div>
  </ToastProvider>,
);
const files = () => ({ types: ['Files'], files: [new File(['x'], 'plan.pdf', { type: 'application/pdf' })] });
const view = () => document.querySelector('.composer')!.getAttribute('data-mode');
const chat = () => screen.getByText('an answer in the chat');

describe('dragging onto the chat', () => {
  it('attaches a dropped file, shown by its name, and the browser does not open it', () => {
    mount();
    expect(fireEvent.dragOver(chat(), { dataTransfer: files() })).toBe(false);
    expect(fireEvent.drop(chat(), { dataTransfer: files() })).toBe(false);
    expect(screen.getAllByRole('button', { name: 'Remove plan.pdf', hidden: true })).toHaveLength(2);
    expect(document.querySelector('.composer__thumbs')!.textContent).toContain('plan.pdf');
  });

  it('gives the text back when the file only passes', () => {
    mount();
    fireEvent.dragOver(chat(), { dataTransfer: files() });
    expect(view()).toBe('file');
    fireEvent.dragLeave(chat(), { dataTransfer: files(), relatedTarget: document.body });
    expect(view()).toBe('text');
  });

  it('leaves a dragged card or words alone', () => {
    mount();
    const card = { types: ['text/plain'], files: [] };
    expect(fireEvent.dragOver(chat(), { dataTransfer: card })).toBe(true);
    expect(fireEvent.drop(chat(), { dataTransfer: card })).toBe(true);
    expect(view()).toBe('text');
  });
});
