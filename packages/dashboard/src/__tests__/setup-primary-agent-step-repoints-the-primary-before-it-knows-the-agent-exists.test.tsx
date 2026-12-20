// 8112 — the Setup primary-agent step provisions the agent FIRST; settings are written only after
// the server accepted it, with the id the server answered with (the primary is never found by name).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';

const state = vi.hoisted(() => ({
  provision: { ok: false, error: 'refused' } as { ok: boolean; error?: string; data?: unknown },
  identity: { ok: true } as { ok: boolean; error?: string },
  settingWrites: [] as Array<[string, string]>,
}));
vi.mock('../lib/api', async () => {
  const { apiStub } = await import('./helpers/api-stub');
  return apiStub(await vi.importActual<Record<string, unknown>>('../lib/api'), {
    getModels: vi.fn(async () => ({ ok: true, data: [{ id: 'm1', name: 'M1', apiModelId: 'm1', providerId: 'p', capabilities: ['chat'], isEnabled: true }] })),
    getSetting: vi.fn(async () => ({ ok: true, data: { value: null } })),
    request: vi.fn(async () => state.provision),
    setSetting: vi.fn(async (k: string, v: string) => { state.settingWrites.push([k, v]); return { ok: true, data: { key: k, value: v } }; }),
    generateIdentity: vi.fn(async () => state.identity),
  });
});
const toast = vi.hoisted(() => ({ calls: [] as Array<{ level: string; message: string }> }));
vi.mock('../hooks/useToast', () => {
  const record = (level: string) => (message: string) => { toast.calls.push({ level, message }); };
  const value = { toasts: [], addToast: () => {}, addActionToast: () => {}, removeToast: () => {}, removeToastByKey: () => {}, info: record('info'), success: record('success'), warning: record('warning'), error: record('error') };
  return { useToast: () => value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import { PrimaryAgentStep } from '../pages/Setup';

const run = async () => {
  render(<PrimaryAgentStep />);
  await waitFor(() => expect(screen.getByPlaceholderText(/Your agent's name/)).toBeTruthy());
  fireEvent.change(screen.getByPlaceholderText(/Your agent's name/), { target: { value: 'Scout' } });
  fireEvent.click(screen.getByRole('button', { name: /Configure Scout/ }));
};

beforeEach(() => { state.settingWrites.length = 0; state.identity = { ok: true }; });

describe('PrimaryAgentStep', () => {
  it('a refused provision writes no primary_agent_id and shows the error, not "configured"', async () => {
    state.provision = { ok: false, error: 'refused' };
    await run();
    await waitFor(() => expect(toast.calls).toContainEqual({ level: 'error', message: 'refused' }));
    expect(state.settingWrites.some(([k]) => k === 'primary_agent_id')).toBe(false);
    expect(screen.queryByText(/is configured!/)).toBeNull();
  });

  it('writes the id the server answered with, after provisioning', async () => {
    state.provision = { ok: true, data: { id: 'stored-id', name: 'Scout', action: 'updated' } };
    await run();
    await screen.findByText(/Scout is configured!/);
    expect(state.settingWrites).toContainEqual(['primary_agent_id', 'stored-id']);
  });

  it('a failed identity write is not marked configured', async () => {
    state.provision = { ok: true, data: { id: 'zed', name: 'Scout', action: 'created' } };
    state.identity = { ok: false, error: 'x' };
    await run();
    await screen.findByText('Agent created, but its identity files could not be written: x');
    expect(screen.queryByText(/is configured!/)).toBeNull();
  });
});

describe('PrimaryAgentStep re-run soul', () => {
  it('says when the soul has no Rules section, and sends the style and restyle only after the owner chose a style', async () => {
    state.provision = { ok: true, data: { id: 'zed', name: 'Scout', action: 'updated' } };
    state.identity = { ok: true, data: { soulHasNoRules: true } } as never;
    const api = await import('../lib/api');
    const lastCall = () => (api.generateIdentity as unknown as { mock: { calls: Array<[{ restyle?: boolean; communicationStyle?: string }]> } }).mock.calls.at(-1)![0];
    await run();
    await screen.findByText(/has no Rules section, so its style and rules were not changed/);
    expect(lastCall().restyle).toBe(false);
    expect(lastCall().communicationStyle).toBeUndefined();
    fireEvent.click(screen.getByLabelText(/formal/i));
    fireEvent.click(screen.getByRole('button', { name: /Configure Scout/ }));
    await waitFor(() => expect(lastCall().restyle).toBe(true));
    expect(lastCall().communicationStyle).toBe('formal');
  });
});
