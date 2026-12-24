// A saved model that no longer exists can be cleared: picking (none) offers Save, which stores nothing.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';

vi.mock('../../../hooks/useToast', () => ({
  useToast: () => ({ success: () => {}, error: () => {} }),
  ToastProvider: ({ children }: { children: ReactElement }) => children,
}));
vi.mock('../../../lib/api', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../../lib/api');
  return {
    ...actual,
    getSetting: vi.fn(async () => ({ ok: true, data: { value: 'm-gone' } })),
    setSetting: vi.fn(async () => ({ ok: true, data: {} })),
  };
});

import * as api from '../../../lib/api';
import { FallbackVisionModelCard } from '../CapabilityModelCards';

describe('a gone model pick', () => {
  for (const [when, models] of [
    ['another model is on', [{ id: 'm-here', name: 'A vision model', isEnabled: true, capabilities: ['vision'] }]],
    ['no model is on', []],
  ] as const) {
    it(`is cleared by (none) and Save when ${when}`, async () => {
      vi.mocked(api.setSetting).mockClear();
      render(<FallbackVisionModelCard models={models as never} />);
      const select = await screen.findByRole('combobox') as HTMLSelectElement;
      await waitFor(() => expect(select.value).toBe('m-gone'));
      fireEvent.change(select, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(api.setSetting).toHaveBeenCalledWith('dojo_fallback_vision_model_id', ''));
    });
  }
});
