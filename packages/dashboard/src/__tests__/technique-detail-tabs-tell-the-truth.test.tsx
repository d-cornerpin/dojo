// The technique Files/Usage/Versions tabs must tell the truth: the latest click
// wins, a failed read never shows another file's text, and a failed load is not
// an honest-looking empty record.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

type Answer = { ok: boolean; data?: unknown; error?: string };
const server = vi.hoisted(() => ({
  pending: new Map<string, (a: unknown) => void>(),
  fixed: new Map<string, unknown>(),
  calls: [] as string[],
}));
vi.mock('../lib/api', () => ({
  request: vi.fn((path: string, init?: { method?: string }) => {
    server.calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (server.fixed.has(path)) return Promise.resolve(server.fixed.get(path));
    return new Promise((resolve) => { server.pending.set(path, resolve); });
  }),
}));
const toastStub = { error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn() };
vi.mock('../hooks/useToast', () => ({ useToast: () => toastStub }));

import { FilesTab, UsageTab, VersionsTab } from '../components/TechniqueDetailTabs';

const technique = {
  id: 't1',
  files: [
    { path: 'a.md', size: 1, isDirectory: false },
    { path: 'b.md', size: 1, isDirectory: false },
  ],
};
const usageAnswer = {
  uses: [{ id: 'u1', agentId: 'abcdefghij', agentName: 'Worker', usedAt: '2026-10-27T00:00:00.000Z', success: true, notes: null }],
  spentUsd30d: 1.2,
};
const answer = (path: string, a: Answer) => server.pending.get(`/techniques${path}`)!(a);

beforeEach(() => { server.pending.clear(); server.fixed.clear(); server.calls.length = 0; });

describe('technique tabs tell the truth', () => {
  it('an empty technique says one thing and does not ask for a file to be picked', () => {
    render(<FilesTab technique={{ id: 't1', files: [] }} />);
    expect(screen.getByText('No files yet.')).toBeTruthy();
    expect(screen.queryByText('Pick a file to see it.')).toBeNull();
  });

  it('shows the latest click even when the older read answers last', async () => {
    render(<FilesTab technique={technique} />);
    fireEvent.click(screen.getByText(/a\.md/));
    fireEvent.click(screen.getByText(/b\.md/));
    answer('/t1/files/b.md', { ok: true, data: { content: 'TEXT OF B' } });
    await screen.findByText('TEXT OF B');
    answer('/t1/files/a.md', { ok: true, data: { content: 'TEXT OF A' } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('TEXT OF A')).toBeNull();
    expect(screen.getByText('TEXT OF B')).toBeTruthy();
  });

  it('asks for a file whose name has #, ? or & by its whole name', () => {
    render(<FilesTab technique={{ id: 't1', files: [{ path: 'notes/R&D #1?.md', size: 1, isDirectory: false }] }} />);
    fireEvent.click(screen.getByText(/R&D/));
    expect(server.calls).toEqual(['GET /techniques/t1/files/notes/R%26D%20%231%3F.md']);
  });

  it('a failed read shows the error, not the previous file', async () => {
    render(<FilesTab technique={technique} />);
    fireEvent.click(screen.getByText(/a\.md/));
    answer('/t1/files/a.md', { ok: true, data: { content: 'TEXT OF A' } });
    await screen.findByText('TEXT OF A');
    fireEvent.click(screen.getByText(/b\.md/));
    answer('/t1/files/b.md', { ok: false, error: 'disk gone' });
    await screen.findByText(/disk gone/);
    expect(screen.queryByText('TEXT OF A')).toBeNull();
  });

  it('a failed usage load says so with Retry, not "No usage recorded yet."', async () => {
    server.fixed.set('/techniques/t1/usage', { ok: false, error: 'db busy' });
    render(<UsageTab techniqueId="t1" />);
    await screen.findByText(/Could not load usage: db busy/);
    expect(screen.getByText('Retry')).toBeTruthy();
    expect(screen.queryByText('No usage recorded yet.')).toBeNull();
  });

  it('a failed versions load says so with Retry', async () => {
    server.fixed.set('/techniques/t1/versions', { ok: false, error: 'db busy' });
    render(<VersionsTab techniqueId="t1" />);
    await screen.findByText(/Could not load versions: db busy/);
    expect(screen.getByText('Retry')).toBeTruthy();
  });

  it('restoring an older version posts the restore and reads the versions again; the newest has no button', async () => {
    const version = (n: number) => ({ id: `v${n}`, versionNumber: n, techniqueMd: `text ${n}`, changedBy: null, changeSummary: `change ${n}`, createdAt: '2026-10-27T00:00:00.000Z' });
    server.fixed.set('/techniques/t1/versions', { ok: true, data: [version(3), version(2), version(1)] });
    server.fixed.set('/techniques/t1/versions/1/restore', { ok: true, data: {} });
    render(<VersionsTab techniqueId="t1" />);
    fireEvent.click(await screen.findByText('Version 3'));
    expect(screen.queryByText('Restore these instructions')).toBeNull();
    fireEvent.click(screen.getByText('Version 1'));
    fireEvent.click(screen.getByText('Restore these instructions'));
    fireEvent.click(screen.getByText('Yes, restore'));
    await waitFor(() => expect(server.calls.filter(c => c === 'GET /techniques/t1/versions')).toHaveLength(2));
    expect(server.calls).toContain('POST /techniques/t1/versions/1/restore');
  });

  it('Retry asks again and shows the rows', async () => {
    server.fixed.set('/techniques/t1/usage', { ok: false, error: 'db busy' });
    render(<UsageTab techniqueId="t1" />);
    await screen.findByText(/db busy/);
    server.fixed.set('/techniques/t1/usage', { ok: true, data: usageAnswer });
    fireEvent.click(screen.getByText('Retry'));
    await waitFor(() => expect(screen.getByText('Worker')).toBeTruthy());
  });

  it('the Usage tab shows what the turns that used it spent in the last 30 days', async () => {
    server.fixed.set('/techniques/t1/usage', { ok: true, data: usageAnswer });
    render(<UsageTab techniqueId="t1" />);
    await screen.findByText('Spent in turns that used it, last 30 days: $1.20');
    expect(screen.getByText('Worker')).toBeTruthy();
  });
});
