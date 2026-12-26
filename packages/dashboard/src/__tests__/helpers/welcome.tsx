// The chat page with messages that came while the owner was away; the test file mocks the api, the socket and the toasts.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import type { ActivityItem } from '@dojo/shared';
import * as api from '../../lib/api';
import { chatPage } from './chat-shell';
import { resetFrames } from './frames';

const said = (id: string, content: string) => ({ id, agentId: 'primary', role: 'assistant', content, createdAt: new Date().toISOString(), conversationId: 'c1' });
export const brought = (id: string, seq: number, text: string): ActivityItem =>
  ({ id, seq, agentId: 'primary', agentName: 'Desk', agentEnded: false, text, at: Date.now(), seen: false, repliedAt: null, files: [] });
export const summary = (...welcome: ActivityItem[]) =>
  vi.mocked(api.getActivitySummary).mockResolvedValue({ ok: true, data: { unread: welcome.length, welcome, through: welcome[0]?.seq ?? null } });

export async function comeHome(...welcome: ActivityItem[]) {
  resetFrames();
  vi.clearAllMocks();
  vi.mocked(api.getChatHistory).mockResolvedValue({ ok: true, data: [said('old', 'Said before'), ...welcome.map((w) => said(w.id, w.text))] } as never);
  summary(...welcome);
  const page = render(chatPage);
  await screen.findByText('Said before');
  await act(async () => {});
  return page;
}
export const welcome = () => screen.queryByRole('region', { name: 'While you were away' });
export const box = () => screen.getByRole('textbox', { name: /^Message/ });
export const later = (minutes: number) => { const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now + minutes * 60_000); };
export const sign = () => act(async () => { fireEvent.keyDown(window, { key: 'Shift' }); });
export const go = (to: string) => act(async () => { fireEvent.click(screen.getByText(`go ${to}`)); });
