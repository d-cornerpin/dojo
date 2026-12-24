// Saving from the Technique Mat writes what was changed there and nothing else: stored files are never
// sent back, a file that is not text is refused, and only an unsaved file offers a remove button.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { emitFrame, resetFrames } from './helpers/frames';

const request = vi.hoisted(() => vi.fn());
const getSetting = vi.hoisted(() => vi.fn());
const getChatHistory = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, request, getSetting, getChatHistory };
});
vi.mock('../hooks/useWebSocket', async () => {
  const { fakeUseWebSocket } = await import('./helpers/frames');
  const stable = fakeUseWebSocket();
  return { useWebSocket: () => stable };
});
vi.mock('../components/RightDockProvider', () => ({ useRightDock: () => ({ close: () => {} }) }));

import { TechniqueSessionProvider, useTechniqueSession, type TechniqueSessionApi } from '../components/TechniqueSessionProvider';
import { TechniqueMatDock } from '../components/TechniqueMatDock';

let latest: TechniqueSessionApi;
const Probe = () => { latest = useTechniqueSession(); return null; };
let instructions = '';
let state = 'draft';
const detail = () => ({ ok: true, data: { id: 't1', name: 'Tech', description: 'd', tags: [], instructions, state, files: [{ path: 'logo.png', isDirectory: false }] } });
const writes = () => request.mock.calls.filter((c) => c[1]?.method === 'PUT').map((c) => c[0]);

async function openMat(mode: 'new' | 'edit' = 'edit') {
  const view = render(<MemoryRouter><TechniqueSessionProvider><Probe /><TechniqueMatDock /></TechniqueSessionProvider></MemoryRouter>);
  await waitFor(() => expect(getSetting).toHaveBeenCalled());
  act(() => latest.start(mode, mode === 'edit' ? 't1' : undefined));
  await waitFor(() => expect(latest.ready).toBe(true));
  return view;
}
const drop = (container: HTMLElement, files: File[]) =>
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } });

beforeEach(() => {
  resetFrames();
  instructions = 'Use {{NEEDS_FROM_USER:HOST}}';
  state = 'draft';
  request.mockReset(); getSetting.mockReset(); getChatHistory.mockReset();
  getSetting.mockResolvedValue({ ok: true, data: { key: 'k', value: 'trainer-1' } });
  getChatHistory.mockResolvedValue({ ok: true, data: [] });
  request.mockImplementation(async (path: string, opts?: { method?: string }) =>
    path === '/techniques/t1' && !opts?.method ? detail() : { ok: true, data: { content: 'bytes' } });
});

describe('the Technique Mat', () => {
  it('saving an untouched technique rewrites no file and no instructions', async () => {
    await openMat();
    await act(async () => { await latest.saveTechnique(false); });
    expect(writes()).toEqual(['/techniques/t1']);
  });

  it('a dropped text file and typed instructions are written; a file that is not text is refused', async () => {
    const { container } = await openMat();
    drop(container, [new File(['hello'], 'R&D notes.md'), new File([new Uint8Array([0x89, 0x50, 0, 0xff])], 'pic.png')]);
    await screen.findByText(/takes only files it can read as text: pic\.png/);
    await screen.findByText('R&D notes.md');
    fireEvent.change(screen.getByPlaceholderText(/## Purpose/), { target: { value: 'typed here' } });
    await act(async () => { await latest.saveTechnique(false); });
    expect(writes()).toEqual(['/techniques/t1/files/R%26D%20notes.md', '/techniques/t1/instructions', '/techniques/t1']);
  });

  it('only a file added on the Mat can be removed', async () => {
    const { container } = await openMat();
    expect(screen.queryByRole('button', { name: /Remove logo\.png/ })).toBeNull();
    drop(container, [new File(['x'], 'new.md')]);
    fireEvent.click(await screen.findByRole('button', { name: /Remove new\.md/ }));
    expect(screen.queryByText('new.md')).toBeNull();
  });

  it('text filled in on disk replaces the loaded text and is not written over', async () => {
    await openMat();
    instructions = 'Use example.com';
    await act(async () => { emitFrame('technique:updated', { data: { id: 't1' } }); });
    await waitFor(() => expect(latest.canvas.instructions).toBe('Use example.com'));
    await act(async () => { await latest.saveTechnique(false); });
    expect(writes()).toEqual(['/techniques/t1']);
  });

  it('a file not yet saved stays through a reload and is written, and a refused second save shows what is stored', async () => {
    const { container } = await openMat('new');
    drop(container, [new File(['x'], 'mine.md')]);
    await screen.findByText('mine.md');
    const save = () => emitFrame('chat:tool_call', { agentId: 'trainer-1', tool: 'save_technique', args: { name: 't1', instructions: 'refined' } });
    act(save);
    await act(async () => { emitFrame('technique:created', { data: { id: 't1' } }); });
    await waitFor(() => expect(latest.canvas.state).toBe('draft'));
    expect(screen.getByText('mine.md')).toBeTruthy();
    act(save);
    expect(latest.canvas.instructions).toBe(instructions);
    await act(async () => { await latest.saveTechnique(false); });
    expect(writes()).toEqual(['/techniques/t1/files/mine.md', '/techniques/t1']);
  });

  it('an update of another technique does not reach the Mat', async () => {
    await openMat();
    act(() => { emitFrame('chat:tool_call', { agentId: 'trainer-1', tool: 'update_technique', args: { name: 'other', instructions: 'theirs' } }); });
    act(() => { emitFrame('chat:tool_call', { agentId: 'trainer-1', tool: 'save_technique', args: { name: 'other', instructions: 'theirs' } }); });
    expect(latest.canvas.instructions).toBe('Use {{NEEDS_FROM_USER:HOST}}');
  });

  it('a published technique says so, offers Save and no Publish', async () => {
    state = 'published';
    await openMat();
    expect(screen.getByText('Published')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Publish|Save draft/ })).toBeNull();
  });
});
