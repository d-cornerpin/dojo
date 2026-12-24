import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

const fns = vi.hoisted(() => ({ getModels: vi.fn(), getDreamingConfig: vi.fn(), updateDreamingConfig: vi.fn() }));
vi.mock('../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../lib/api');
  return { ...actual, ...fns };
});
vi.mock('../hooks/useWebSocket', () => ({ useWebSocket: () => ({ subscribe: () => () => {} }) }));
vi.mock('../hooks/useToast', async () => {
  const { fakeToast } = await import('./helpers/frames');
  const t = fakeToast();
  return { useToast: () => t.value, ToastProvider: ({ children }: { children: ReactElement }) => children };
});

import { DreamerStep } from '../pages/Setup';
import { nextButton, pressNext, renderStep } from './helpers/setup-step';

const ok = (data: unknown) => ({ ok: true, data });
beforeEach(() => {
  for (const f of Object.values(fns)) f.mockReset();
  fns.getModels.mockResolvedValue(ok([]));
  fns.updateDreamingConfig.mockResolvedValue(ok({}));
});

describe('setup Dreamer step', () => {
  it('offers no dream mode and saves only the model and the time', async () => {
    fns.getDreamingConfig.mockResolvedValue(ok({ modelId: 'm1', dreamTime: '03:00' }));
    renderStep(DreamerStep);
    await waitFor(() => expect(nextButton().disabled).toBe(false));
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.change(document.querySelector('input[type="time"]')!, { target: { value: '04:30' } });
    await pressNext();
    await waitFor(() => expect(fns.updateDreamingConfig).toHaveBeenCalledWith({ modelId: 'm1', dreamTime: '04:30' }));
  });
});
