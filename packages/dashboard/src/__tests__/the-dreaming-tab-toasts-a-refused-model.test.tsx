// THE DREAMING TAB RIDES THE SERVER'S REFUSAL OF THE DREAMER'S MODEL ON THE DASHBOARD'S TOAST.
// The owner's rule: a refusal is a toast, not a red line inside the card.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const SENTENCE = 'big-local:9b needs about 6.4 GB of memory. This box has 16 GB; after the desktop, the engine, the embedder and the Dojo\'s own two models, about 2.5 GB is open. Choose a smaller local model or a cloud model.';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'));
});
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import * as api from '../lib/api';
import { DreamingTab } from '../components/settings/DreamingTab';

const model = (id: string, cost: number | null, caps: string[] = ['chat'], notForAgents: string | null = null) =>
  ({ id, name: id, apiModelId: id, providerId: 'p', capabilities: caps, isEnabled: true, inputCostPerM: cost, outputCostPerM: cost, notForAgents, notAChatModel: notForAgents === 'not a chat model' }) as never;
const MODELS = [model('local-9b', 0), model('decider', 0, ['decision'], 'not a chat model'), model('cloud-small', 0.25), model('cloud-big', 3)];

beforeEach(() => {
  toast.calls.length = 0;
  vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: MODELS } as never);
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
  vi.mocked(api.getDreamingConfig).mockResolvedValue({ ok: true, data: { modelId: '', dreamTime: '03:00', dreamMode: 'full' } } as never);
  vi.mocked(api.getLatestDream).mockResolvedValue({ ok: true, data: null } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the Dreaming tab', () => {
  it('toasts the refusal and shows no "Saved!"', async () => {
    vi.mocked(api.updateDreamingConfig).mockResolvedValue({ ok: false, error: SENTENCE } as never);
    render(<DreamingTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dreaming' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Save' }).length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);   // the Dreamer's own (the Healer card follows)
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText('Saved')).toBeNull();
  });
});
