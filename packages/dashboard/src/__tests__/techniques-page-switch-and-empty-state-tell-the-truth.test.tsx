import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const request = vi.fn();
const toastError = vi.fn();
vi.mock('../lib/api', () => ({
  request: (...a: unknown[]) => request(...a),
  requestForm: vi.fn(),
}));
vi.mock('../hooks/useWebSocket', () => ({
  useWebSocket: () => ({ subscribe: () => () => undefined, reconnectCount: 0 }),
}));
const toastStub = { error: toastError, info: vi.fn(), warning: vi.fn(), success: vi.fn() };
vi.mock('../hooks/useToast', () => ({ useToast: () => toastStub }));

import { Techniques } from '../pages/Techniques';

const tech = (id: string, tags: string[]) => ({
  id, name: `Tech ${id}`, description: 'd', state: 'published', tags, authorAgentName: 'A',
  enabled: true, usageCount: 0, lastUsedAt: null, version: 1, createdAt: '2026-01-01T00:00:00Z', importedFrom: null as string | null, pinned: false,
  publishedAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
});
const ALL = [tech('t1', ['x']), tech('t2', ['y'])];

function serve(opts: { putOk?: boolean } = {}) {
  request.mockImplementation(async (path: string, init?: { method?: string }) => {
    if (init?.method === 'PUT') return opts.putOk === false ? { ok: false, error: 'refused' } : { ok: true, data: {} };
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    const tag = q.get('tag'); const search = q.get('search');
    let rows = ALL;
    if (tag) rows = rows.filter((t) => t.tags.includes(tag));
    if (search) rows = rows.filter((t) => t.name.includes(search));
    return { ok: true, data: rows };
  });
}
const view = () => render(<MemoryRouter><Techniques /></MemoryRouter>);

beforeEach(() => { request.mockReset(); toastError.mockReset(); });

describe('Techniques page tells the truth', () => {
  it('a refused toggle leaves the switch as it was and shows the error', async () => {
    serve({ putOk: false });
    view();
    const sw = (await screen.findAllByRole('switch', { name: 'Enabled' }))[0];
    expect(sw.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sw);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith('refused'));
    expect(screen.getAllByRole('switch', { name: 'Enabled' })[0].getAttribute('aria-checked')).toBe('true');
  });

  it('an accepted toggle flips the switch', async () => {
    serve();
    view();
    fireEvent.click((await screen.findAllByRole('switch', { name: 'Enabled' }))[0]);
    await waitFor(() => expect(screen.getAllByRole('switch', { name: 'Enabled' })[0].getAttribute('aria-checked')).toBe('false'));
    expect(request).toHaveBeenCalledWith('/techniques/t1', expect.objectContaining({ method: 'PUT', body: '{"enabled":false}' }));
  });

  it('the pin button sends the pin and shows pressed, with the tip naming the next act', async () => {
    serve();
    view();
    const pin = (await screen.findAllByRole('button', { name: 'Pinned' }))[0];
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    expect(pin.getAttribute('data-tip')).toBe('Pin');
    fireEvent.click(pin);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Pinned' })[0].getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getAllByRole('button', { name: 'Pinned' })[0].getAttribute('data-tip')).toBe('Unpin');
    expect(request).toHaveBeenCalledWith('/techniques/t1', expect.objectContaining({ method: 'PUT', body: '{"pinned":true}' }));
  });

  it('a draft has no Enabled switch and says Draft, but can still be pinned and shared', async () => {
    request.mockResolvedValue({ ok: true, data: [{ ...tech('t1', ['x']), state: 'draft' }] });
    view();
    expect(await screen.findByText('Draft', { selector: '.badge' })).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('button', { name: 'Pinned' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share technique' })).toBeTruthy();
  });

  it('with one tag chosen the other tags are still offered', async () => {
    serve();
    view();
    const select = (await screen.findByLabelText('Tag filter')) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(3));
    fireEvent.change(select, { target: { value: 'x' } });
    await waitFor(() => expect(screen.getAllByRole('switch', { name: 'Enabled' })).toHaveLength(1));
    const after = screen.getByLabelText('Tag filter') as HTMLSelectElement;
    expect([...after.options].map((o) => o.value)).toContain('y');
  });

  it('a search that matches nothing says so, with no extra button; clearing the search restores the list', async () => {
    serve();
    view();
    await screen.findAllByRole('switch', { name: 'Enabled' });
    fireEvent.change(screen.getByLabelText('Search techniques'), { target: { value: 'nomatch' } });
    expect(await screen.findByText('No techniques match these filters.')).toBeTruthy();
    expect(screen.queryByText('No techniques yet')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Search techniques'), { target: { value: '' } });
    await waitFor(() => expect(screen.getAllByRole('switch', { name: 'Enabled' })).toHaveLength(2));
  });

  it('a published, never-used card says how long it has gone unused', async () => {
    serve();
    view();
    expect((await screen.findAllByText(/unused since published 20d ago/)).length).toBeGreaterThan(0);
  });

  it('only an imported technique shows the Imported mark', async () => {
    request.mockResolvedValue({ ok: true, data: [{ ...tech('t1', ['x']), importedFrom: 'shared-thing' }, tech('t2', ['y'])] });
    view();
    await waitFor(() => expect(screen.getAllByRole('switch', { name: 'Enabled' })).toHaveLength(2));
    expect(screen.getAllByText('Imported')).toHaveLength(1);
  });

  it('no filters and nothing yet still says "No techniques yet"', async () => {
    request.mockResolvedValue({ ok: true, data: [] });
    view();
    expect(await screen.findByText('No techniques yet')).toBeTruthy();
  });
});
