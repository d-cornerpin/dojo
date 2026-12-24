// THE SETUP WIZARD'S DREAMER STEP SHOWS THE SERVER'S REFUSAL OF THE DREAMER'S MODEL AS A TOAST, NOT A RED LINE.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const SENTENCE = 'big-local:9b needs about 11.3 GB of memory to run with its 32K-token window. Choose a smaller local model or a cloud model.';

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
import { DreamerStep } from '../pages/Setup';
import { pressNext, renderStep } from './helpers/setup-step';

// A Sonnet-class model: the step defaults to it, so no model-fit request runs while the test presses Next.
const SONNET = { id: 'cloud-sonnet', name: 'cloud-sonnet', apiModelId: 'claude-sonnet-4', providerId: 'p', capabilities: ['chat'], isEnabled: true, inputCostPerM: 3, outputCostPerM: 15, notForAgents: null, notAChatModel: false } as never;

beforeEach(() => {
  toast.calls.length = 0;
  vi.mocked(api.getModels).mockResolvedValue({ ok: true, data: [SONNET] } as never);
  vi.mocked(api.getDreamingConfig).mockResolvedValue({ ok: true, data: { modelId: '', dreamTime: '03:00' } } as never);
  vi.mocked(api.updateDreamingConfig).mockResolvedValue({ ok: false, error: SENTENCE } as never);
});
afterEach(() => { vi.clearAllMocks(); });

describe('the setup Dreamer step', () => {
  it('a refused model rides the toast, shows no red line and never says the nightly line', async () => {
    renderStep(DreamerStep);
    await waitFor(() => expect(screen.getAllByRole('combobox').length).toBeGreaterThan(0));
    await pressNext();
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(screen.queryByText(/will process conversations every night/)).toBeNull();
  });
});
