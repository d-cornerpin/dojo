// ════════════════════════════════════════════════════════════════════════════
// A FORENSIC SEARCH LISTS THE COPY IN AN UNREAD ARCHIVE, AND THE PURGE
// CONFIRM SAYS THE OWNER'S CHAT HISTORY IS KEPT.
//
// The scripted search returns one hit of the new kind "archive": a message
// inside a conversation the Dreamer has not read yet. The panel must draw
// that group, purge it through the same route, and the confirm text must
// describe the new purge truthfully: a summary keeps its place, and the
// stored messages themselves are never deleted.
// The server is a scripted `request`.
// ════════════════════════════════════════════════════════════════════════════
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const fns = vi.hoisted(() => ({ confirmSpy: vi.fn(() => true), purgeBodies: [] as string[] }));

vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return {
    ...actual,
    request: vi.fn(async (path: string, init?: { body?: string }) => {
      if (path.startsWith('/memory/forensic-search')) {
        return {
          ok: true,
          data: {
            query: 'the gate code',
            total: 1,
            hits: [
              { kind: 'archive', id: 'arch-1:msg-1', agentId: 'a', title: 'Not yet read by the Dreamer', preview: 'the gate code', createdAt: null },
            ],
          },
        };
      }
      if (init?.body) fns.purgeBodies.push(init.body);
      return { ok: true, data: { deleted: 1, total: 1, results: [{ kind: 'archive', id: 'arch-1:msg-1', deleted: true }] } };
    }),
  };
});

import { ForensicSearchPanel } from '../components/ForensicSearchPanel';

const searchBox = (): HTMLInputElement => screen.getByPlaceholderText(/exact text/i) as HTMLInputElement;
const searchButton = (): HTMLElement => screen.getByRole('button', { name: 'Search' });

beforeEach(() => {
  fns.confirmSpy.mockClear();
  fns.purgeBodies.length = 0;
  vi.stubGlobal('confirm', fns.confirmSpy);
});

describe('the forensic panel lists unread archive hits', () => {
  it('after a search the archive group and its preview are shown', async () => {
    render(<ForensicSearchPanel />);
    expect(screen.getByText(/also covers conversations the Dreamer has not read yet/)).toBeTruthy();
    fireEvent.change(searchBox(), { target: { value: 'the gate code' } });
    fireEvent.click(searchButton());
    await screen.findByText('Waiting for the Dreamer (1)');
    expect(screen.getByText('the gate code')).toBeTruthy();
  });

  it('purging the archive hit sends it to the route behind the new confirm text', async () => {
    render(<ForensicSearchPanel />);
    fireEvent.change(searchBox(), { target: { value: 'the gate code' } });
    fireEvent.click(searchButton());
    await screen.findByRole('checkbox');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Purge 1 selected/ }));
    await screen.findByText(/Purged 1 of 1/);
    expect(fns.purgeBodies).toHaveLength(1);
    expect(JSON.parse(fns.purgeBodies[0])).toEqual({ items: [{ kind: 'archive', id: 'arch-1:msg-1' }] });
    expect(fns.confirmSpy).toHaveBeenCalledTimes(1);
    const text = fns.confirmSpy.mock.calls[0][0] as string;
    expect(text).toContain('your chat history itself is kept');
    expect(text).toContain("a summary's words are removed");
    expect(text).not.toContain('summaries, and tracker rows will be deleted');
  });
});
