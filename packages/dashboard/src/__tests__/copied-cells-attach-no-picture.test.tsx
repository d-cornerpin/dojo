// A spreadsheet puts a picture of the copied cells on the clipboard; pasting them pastes the words only.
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

const paste = (html: string) => {
  const picture = new File(['x'], 'image.png', { type: 'image/png' });
  fireEvent.paste(screen.getByRole('textbox', { name: 'Message the Dojo' }), {
    clipboardData: { items: [{ type: 'image/png', getAsFile: () => picture }], getData: () => html },
  });
};
const attached = () => screen.queryAllByRole('button', { name: 'Remove image.png', hidden: true }).length;

describe('pasting', () => {
  it('attaches nothing for cells, and a picture for a picture', () => {
    render(<ToastProvider><Dojo3Composer agentId="primary" onSend={() => {}} /></ToastProvider>);
    paste('<html><body><table><tr><td>1</td></tr></table></body></html>');
    expect(attached()).toBe(0);
    paste('<img src="x.png">');
    expect(attached()).toBeGreaterThan(0);
  });
});
