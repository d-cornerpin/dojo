// The setup PM and Trainer steps show the server's refusal of a chosen model on the dashboard's
// toast, never as a red line inside the step. The server is a scripted `request`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const SENTENCE = 'big-local:9b needs about 11.3 GB of memory to run with its 32K-token window. Choose a smaller local model or a cloud model.';
const server = vi.hoisted(() => ({ refused: new Set<string>() }));
vi.mock('../lib/door', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/door');
  return {
    ...actual,
    request: vi.fn(async (path: string, init?: { method?: string; body?: string }) => {
      if (path.startsWith('/setup/model-fit/')) {
        const id = decodeURIComponent(path.slice('/setup/model-fit/'.length));
        return { ok: true, data: { refused: server.refused.has(id) ? SENTENCE : null } };
      }
      if (init?.method === 'PUT') {
        const value = (JSON.parse(init.body ?? '{}') as { value: string }).value;
        return server.refused.has(value) ? { ok: false, error: SENTENCE } : { ok: true, data: {} };
      }
      return { ok: true, data: {} };
    }),
  };
});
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
import { PMAgentStep, TrainerAgentStep } from '../pages/Setup';

const model = (id: string, cost: number | null, caps: string[] = ['chat'], notForAgents: string | null = null) =>
  ({ id, name: id, apiModelId: id, providerId: 'p', capabilities: caps, isEnabled: true, inputCostPerM: cost, outputCostPerM: cost, notForAgents, notAChatModel: notForAgents === 'not a chat model' }) as never;
const MODELS = [model('local-9b', 0), model('decider', 0, ['decision'], 'not a chat model'), model('cloud-small', 0.25), model('cloud-big', 3)];

beforeEach(() => {
  toast.calls.length = 0;
  server.refused = new Set(['local-9b']);
  vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: MODELS } as never);
  vi.mocked(api.getSetting).mockResolvedValue({ ok: true, data: { value: '' } } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the setup PM and Trainer steps', () => {
  it('the PM step rides the refusal on the error toast, never a line in the step', async () => {
    render(<PMAgentStep />);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('cloud-small'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Tracker' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'local-9b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
  it('the Trainer step rides the refusal on the error toast, never a line in the step', async () => {
    render(<TrainerAgentStep />);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('cloud-small'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Sensei' } });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'local-9b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});
