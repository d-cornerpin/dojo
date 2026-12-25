// After "Restore these instructions" the technique page shows the restored version number and words at once.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const server = vi.hoisted(() => ({ restored: false }));
const version = (n: number, md: string) => ({ id: `v${n}`, versionNumber: n, techniqueMd: md, changedBy: null, changeSummary: `change ${n}`, createdAt: '2026-10-27T00:00:00.000Z' });
const technique = (v: number, words: string) => ({
  id: 't1', name: 'Tidy', description: null, state: 'published', authorAgentName: null, tags: [], enabled: true, pinned: false,
  version: v, usageCount: 0, lastUsedAt: null, buildProjectId: null, createdAt: '2026-10-27T00:00:00.000Z',
  updatedAt: '2026-10-27T00:00:00.000Z', publishedAt: null, instructions: words, files: [],
});
vi.mock('../lib/api', () => ({
  request: vi.fn(async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST' && path === '/techniques/t1/versions/1/restore') { server.restored = true; return { ok: true, data: {} }; }
    if (path === '/techniques/t1') return { ok: true, data: server.restored ? technique(4, 'WORDS OF V1') : technique(3, 'WORDS OF V3') };
    if (path === '/techniques/t1/versions') {
      return { ok: true, data: server.restored ? [version(4, 'WORDS OF V1'), version(3, 'WORDS OF V3'), version(1, 'WORDS OF V1')] : [version(3, 'WORDS OF V3'), version(1, 'WORDS OF V1')] };
    }
    return { ok: false, error: 'unexpected ' + path };
  }),
}));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn() }) }));

import { TechniqueDetail } from '../pages/TechniqueDetail';

beforeEach(() => { server.restored = false; });

describe('the technique page follows a restore', () => {
  it('shows the new version number and the restored words without a reload', async () => {
    render(
      <MemoryRouter initialEntries={['/techniques/t1']}>
        <Routes><Route path="/techniques/:id" element={<TechniqueDetail />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('Versions (v3)'));
    fireEvent.click(await screen.findByText('Version 1'));
    fireEvent.click(screen.getByText('Restore these instructions'));
    fireEvent.click(screen.getByText('Yes, restore'));
    await screen.findByText('Versions (v4)');
    expect(screen.getByText(/^v4/)).toBeTruthy();
    fireEvent.click(screen.getByText('Instructions'));
    expect(screen.getByText(/WORDS OF V1/)).toBeTruthy();
    expect(screen.queryByText(/WORDS OF V3/)).toBeNull();
  });
});
