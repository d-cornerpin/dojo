// A problem report stands at the end of the chat. One notice holds the orb red until it is settled, and leads to the card.
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../lib/api');
vi.mock('../hooks/useWebSocket', async () => ({ useWebSocket: (await import('./helpers/frames')).fakeUseWebSocket }));
vi.mock('../components/orb/OrbProvider', () => ({ useDojoOrb: () => orb }));
const orb = vi.hoisted(() => ({ setAlert: vi.fn(), setNoteGlyph: vi.fn(), setEmotion: vi.fn(), pulse: vi.fn() }));

import * as api from '../lib/api';
import { ToastProvider } from '../hooks/useToast';
import { Dojo3Notifications } from '../components/Dojo3Notifications';
import { ReportPreviewCard } from '../components/ReportPreviewCard';
import { emitFrame } from './helpers/frames';

it('waits, leads to the card, and goes when the report is settled', async () => {
  const openChat = vi.fn();
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
  vi.mocked(api.listOpenReports).mockResolvedValue({ ok: true, data: [{ id: 'r1', brief: { title: 'A title' } }] } as never);
  vi.mocked(api.getGithubStatus).mockResolvedValue({ ok: true, data: { connected: false } } as never);
  render(<ToastProvider><ReportPreviewCard openChat={openChat} /><Dojo3Notifications /></ToastProvider>);

  const notice = await screen.findByRole('button', { name: /A problem report waits for you/ });
  expect(orb.setAlert).toHaveBeenLastCalledWith(1);
  fireEvent.click(notice);
  expect(openChat).toHaveBeenCalledOnce();
  await waitFor(() => expect(scroll.mock.contexts.at(-1)).toBe(screen.getByText('A title').closest('section, aside, article')));

  vi.mocked(api.listOpenReports).mockResolvedValue({ ok: true, data: [] } as never);
  emitFrame('report:resolved');
  await waitFor(() => expect(screen.queryByText(/A problem report waits for you/)).toBeNull());
  expect(orb.setAlert).toHaveBeenLastCalledWith(0);
});
