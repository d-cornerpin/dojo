// v3.5 A2 — THE DOJO'S TWO MODELS INSTALL THEMSELVES. The setup screen shows their progress and offers
// no choice; the agents' own models are pulled below it. The Ollama tile in Settings → Platform shows
// the pair's state and a Repair button. The tags shown are the ones the server sends (the dashboard
// names neither model itself), so the fixture uses made-up tags.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});

import * as api from '../lib/api';
import { SetupDeps } from '../components/SetupDeps';
import { LocalModelsRow } from '../components/settings/PlatformTab';
import { StandardModels } from '../components/settings/StandardModels';

const TAGS = { decision: 'decider-tag:1', writer: 'writer-tag:1' };
const standard = { current: {} as Record<string, unknown> };
const posts: string[] = [];

beforeEach(() => {
  posts.length = 0;
  standard.current = {
    decision: 'pulling', writer: 'missing', ollama: 'running', residentBytes: 0,
    note: "Installing the Dojo's two models.", tags: TAGS,
    lines: ['Downloading the decision model (decider-tag:1): 40%', 'Downloading the writer (writer-tag:1): 0%'],
  };
  vi.mocked(api.request).mockImplementation((async (path: string, init?: { method?: string }) => {
    if (init?.method === 'POST') posts.push(path);
    if (path === '/setup/deps/check') {
      const yes = { installed: true };
      return { ok: true, data: { node: { installed: true, version: 'v22' }, brew: yes, ollama: { installed: true, running: true }, cliclick: yes, playwright: yes, nomic: yes, gws: yes, gcloud: yes } };
    }
    if (path === '/setup/ollama/standard') return { ok: true, data: standard.current };
    if (path === '/setup/ollama/models') return { ok: true, data: [] };
    return { ok: true, data: {} };
  }) as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('setup: the Dojo\'s two models', () => {
  it('shows both progress lines and never offers a choice for them', async () => {
    render(<SetupDeps />);
    await waitFor(() => expect(screen.getByText("Dojo's two models")).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Downloading the decision model (decider-tag:1): 40%')).toBeTruthy());
    expect(screen.getByText('Downloading the writer (writer-tag:1): 0%')).toBeTruthy();
    expect(screen.queryByText('Choose a Local Model')).toBeNull();
    expect(screen.queryByText('Recommended')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    expect(screen.getByText('Models for your agents')).toBeTruthy();
    // t268 fix round 4 (N-6): each agent's own model writes its summaries; the writer writes one only as the fallback.
    expect(screen.getByText(/the other writes titles, and memory summaries when an agent's own model cannot be reached/)).toBeTruthy();
  });
});

describe('setup is not held by the download (fix round 1)', () => {
  it('Next is ready while the pair is still downloading: it continues in the background', async () => {
    const ready = vi.fn();
    render(<SetupDeps onReady={ready} />);
    await waitFor(() => expect(screen.getByText('Downloading the decision model (decider-tag:1): 40%')).toBeTruthy());
    await waitFor(() => expect(ready).toHaveBeenLastCalledWith(true));
  });

  it('after an install that ran and left a model missing, the setup screen offers Repair and stops polling', async () => {
    standard.current = { ...standard.current, decision: 'missing', writer: 'missing', lines: ['Downloading the writer (writer-tag:1): failed, registry unreachable'], note: 'Not installed yet.' };
    render(<SetupDeps />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Repair' })).toBeTruthy());
    const polls = (): number => vi.mocked(api.request).mock.calls.filter((c) => c[0] === '/setup/ollama/standard').length;
    const before = polls();
    await new Promise((r) => setTimeout(r, 1_300));
    expect(polls()).toBe(before);
  });
});

describe('Settings → Platform: the Ollama tile', () => {
  it('names the pair from the server, says what is missing, and Repair asks the server to install', async () => {
    standard.current = { ...standard.current, decision: 'installed', writer: 'missing', lines: [], note: 'Not installed yet: the writer (writer-tag:1). Use Repair to install it.' };
    render(<StandardModels repair />);
    await waitFor(() => expect(screen.getByText(/Dojo's own models:/)).toBeTruthy());
    const line = screen.getByText(/Dojo's own models:/).textContent ?? '';
    expect(line).toContain('decider-tag:1 (decision)');
    expect(line).toContain('writer-tag:1 (writer)');
    // field failure 2: plain punctuation, no em-dash in owner text
    expect(line).toBe("Dojo's own models: decider-tag:1 (decision): installed; writer-tag:1 (writer): missing");
    expect(line).not.toContain('\u2014');
    expect(screen.getByText(/Not installed yet: the writer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Repair' }));
    await waitFor(() => expect(posts).toContain('/setup/ollama/standard'));
  });

  it('a missing one opens its row by itself, on what the number means and on Repair', async () => {
    standard.current = { ...standard.current, decision: 'installed', writer: 'missing', lines: [], note: '' };
    render(<LocalModelsRow />);
    expect(await screen.findByRole('button', { name: 'Repair' })).toBeTruthy();
    expect(screen.getByText(/How many different agent models each Ollama may keep loaded at once, beside the Dojo's own/)).toBeTruthy();
  });

  it('offers no Repair when both are installed', async () => {
    standard.current = { ...standard.current, decision: 'installed', writer: 'installed', lines: [], note: 'Both standard models are installed (6.2 GB).' };
    render(<StandardModels repair />);
    await waitFor(() => expect(screen.getByText('Both standard models are installed (6.2 GB).')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Repair' })).toBeNull();
  });
});
