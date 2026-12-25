// The delete question is about the results found by the searched words: typing other words or choosing
// all again takes it back, the count names those words, and the search after a delete runs them again.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const request = vi.fn(async (path: string) =>
  path.startsWith('/memory/forensic-search')
    ? {
        ok: true,
        data: {
          query: 'typo',
          total: 2,
          hits: [
            { kind: 'vault', id: 'v1', agentId: 'a', title: 'one', preview: 'typo here', createdAt: null },
            { kind: 'vault', id: 'v2', agentId: 'a', title: 'two', preview: 'typo there', createdAt: null },
          ],
        },
      }
    : { ok: true, data: { deleted: 1, total: 1, results: [{ kind: 'vault', id: 'v1', deleted: true }] } });

vi.mock('../lib/api', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../lib/api')),
  request: (path: string) => request(path),
}));

import { ForensicSearchPanel } from '../components/ForensicSearchPanel';

const type = (value: string) => fireEvent.change(screen.getByPlaceholderText(/exact text/i), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const question = () => screen.queryByRole('button', { name: 'Yes, purge' });

async function tickOneAndAsk(): Promise<void> {
  render(<ForensicSearchPanel />);
  type('typo');
  press('Search');
  await screen.findByText(/typo here/);
  fireEvent.click(screen.getByRole('checkbox', { name: /typo here/ }));
  press('Purge 1 selected');
  expect(question()).toBeTruthy();
}

beforeEach(() => { request.mockClear(); });

describe('find and delete means the words that were searched', () => {
  it('typing other words takes back the delete question, and the count keeps the searched words', async () => {
    await tickOneAndAsk();
    type('other words');
    expect(question()).toBeNull();
    expect(screen.getByText('2 matches for "typo"')).toBeTruthy();
  });

  it('Select all takes back the delete question', async () => {
    await tickOneAndAsk();
    press('Select all');
    expect(question()).toBeNull();
  });

  it('the search that follows a delete runs the searched words, not what is in the box', async () => {
    await tickOneAndAsk();
    type('x');
    press('Purge 1 selected');
    press('Yes, purge');
    await waitFor(() => expect(request.mock.calls.length).toBe(3));
    expect(request.mock.calls[2][0]).toBe('/memory/forensic-search?q=typo');
  });
});
