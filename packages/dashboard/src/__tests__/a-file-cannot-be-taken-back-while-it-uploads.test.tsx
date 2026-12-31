// While a message uploads there is no taking its files back, and a file added then waits for the next one.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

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
import * as api from '../lib/api';

const remove = (name: string) => screen.queryAllByRole('button', { name: `Remove ${name}` });

describe('a message that is uploading', () => {
  it('offers no remove for its files and keeps one added meanwhile', async () => {
    let finish: (v: unknown) => void = () => {};
    vi.mocked(api).uploadFiles.mockReturnValue(new Promise((r) => { finish = r; }) as never);
    const onSend = vi.fn();
    const { container } = render(<ToastProvider><Dojo3Composer agentId="primary" onSend={onSend} /></ToastProvider>);
    const picker = container.querySelector('input[type="file"]') as HTMLInputElement;
    const add = (name: string) => fireEvent.change(picker, { target: { files: [new File(['x'], name)] } });

    add('first.txt');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(remove('first.txt')).toHaveLength(0);
    add('later.txt');
    const sent = { fileId: 'f1', filename: 'first.txt' };
    await act(async () => { finish({ ok: true, data: [sent] }); });

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('(attached files)', [sent], undefined, undefined));
    expect(screen.queryByText('first.txt')).toBeNull();
    expect(remove('later.txt')).not.toHaveLength(0);
  });
});
