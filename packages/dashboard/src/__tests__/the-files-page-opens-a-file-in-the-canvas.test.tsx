import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const getFiles = vi.fn();
const open = vi.fn();
vi.mock('../lib/api', () => ({ getAgentFiles: (...a: unknown[]) => getFiles(...a) }));
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({
    subscribe: () => () => {},
    reconnectCount: 0,
  }),
}));
vi.mock('../components/ActiveAgentProvider', () => ({
  useActiveAgent: () => ({ agentId: 'a1', agentName: 'Alpha' }),
}));
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ open }) }));

import { Files } from '../pages/Files';

const file = (id: string, filename: string) => ({
  id, filename, mimeType: 'application/pdf', size: 2048, path: `/tmp/${filename}`, createdAt: '2026-01-01T00:00:00Z',
});

const renderPage = () => render(<MemoryRouter><Files /></MemoryRouter>);

beforeEach(() => { getFiles.mockReset(); open.mockReset(); });

describe('the Files page', () => {
  it('lists the files with their sizes and a Download link each', async () => {
    getFiles.mockResolvedValueOnce({ ok: true, data: { files: [file('f1', 'one.pdf'), file('f2', 'two.pdf')] } });
    renderPage();
    expect(await screen.findByText('one.pdf')).toBeTruthy();
    expect(screen.getByText('two.pdf')).toBeTruthy();
    expect(screen.getAllByText(/2\.0KB/).length).toBe(2);
    const links = screen.getAllByRole('link', { name: 'Download' });
    expect(links.map((a) => a.getAttribute('href')).sort()).toEqual(['/api/upload/download/f1', '/api/upload/download/f2']);
  });

  it('Open asks the dock to open the file in the canvas', async () => {
    getFiles.mockResolvedValueOnce({ ok: true, data: { files: [file('f1', 'one.pdf')] } });
    renderPage();
    fireEvent.click(await screen.findByText('Open'));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'canvas',
      title: 'one.pdf',
      url: '/api/upload/download/f1?inline=1',
    }));
  });

  it('a failed load says so, with Retry, and Retry asks again', async () => {
    getFiles.mockResolvedValueOnce({ ok: false, error: 'boom' });
    renderPage();
    expect(await screen.findByText(/boom/)).toBeTruthy();
    getFiles.mockResolvedValueOnce({ ok: true, data: { files: [file('f1', 'one.pdf')] } });
    fireEvent.click(screen.getByText('Retry'));
    expect(await screen.findByText('one.pdf')).toBeTruthy();
    expect(getFiles).toHaveBeenCalledTimes(2);
  });

  it('an empty list says nothing yet', async () => {
    getFiles.mockResolvedValueOnce({ ok: true, data: { files: [] } });
    renderPage();
    expect(await screen.findByText(/Nothing yet\./)).toBeTruthy();
  });

  it('a reply without a files field reads as an empty list, never a throw', async () => {
    getFiles.mockResolvedValueOnce({ ok: true, data: [] });
    renderPage();
    expect(await screen.findByText(/Nothing yet\./)).toBeTruthy();
  });
});
