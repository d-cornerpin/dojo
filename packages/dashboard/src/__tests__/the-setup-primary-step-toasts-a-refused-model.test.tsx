// The setup primary-agent step shows the server's refusal of the chosen model on the dashboard's
// toast, never as a red line inside the step. The server is a scripted `request`.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const SENTENCE = 'big-local:9b needs about 6.4 GB of memory. Choose a smaller local model or a cloud model.';

vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: [{ id: 'm1', name: 'M1', apiModelId: 'm1', providerId: 'p', capabilities: ['chat'], isEnabled: true }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    request: vi.fn(async (path: string) => path === '/setup/provision-agent' ? { ok: false, error: SENTENCE } : { ok: true, data: {} }),
    setSetting: vi.fn(async (k: string, v: string) => ({ ok: true, data: { key: k, value: v } })),
    generateIdentity: vi.fn(async () => ({ ok: true })),
  });
});
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import { PrimaryAgentStep } from '../pages/Setup';
import { pressNext, renderStep } from './helpers/setup-step';

beforeEach(() => { toast.calls.length = 0; });

describe('PrimaryAgentStep', () => {
  it('a refused model rides the error toast, never an inline line in the step', async () => {
    renderStep(PrimaryAgentStep);
    await waitFor(() => expect(screen.getByPlaceholderText(/Your agent's name/)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText(/Your agent's name/), { target: { value: 'Scout' } });
    await pressNext();
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: SENTENCE }));
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});
